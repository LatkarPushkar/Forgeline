import { exec, execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { FACTORY_ROOT } from './paths.js';
import { HttpError } from './projects.js';

/**
 * Installing what the Setup page finds missing, from a button.
 *
 * Every command is fixed here, on the server: the page sends only an item id and can never choose
 * what runs. Commands are argument lists started without a shell, except npm, which on Windows is
 * a .cmd and has to go through cmd.exe (its arguments are still constants).
 *
 * One install runs at a time (winget does not like running twice). Each step is skipped when its
 * check already passes, so pressing Install again only does what is still missing.
 */

interface Step {
  label: string;
  /** argv; the first entry is the program */
  cmd: string[];
  /** a shell command that succeeds when this step is already done */
  check?: string;
  /** argv that brings an installed copy up to date (no update offered without it) */
  update?: string[];
  /** how to ask whether a newer version exists */
  probe?: { winget: string } | { npm: string; installed: string };
}
interface Recipe { steps: Step[]; note?: string; /** the button's word, default Install */ verb?: 'Install' | 'Start' }

const winget = (id: string, label: string, check?: string): Step => ({
  label,
  cmd: ['winget', 'install', ...wingetArgs(id)],
  check,
  update: ['winget', 'upgrade', ...wingetArgs(id)],
  probe: { winget: id },
});
const wingetArgs = (id: string) => ['--id', id, '-e', '--source', 'winget', '--silent', '--disable-interactivity',
  '--accept-package-agreements', '--accept-source-agreements'];
const npm = (args: string[], label: string, check?: string): Step => ({ label, cmd: ['cmd.exe', '/d', '/s', '/c', 'npm', ...args], check });

/** PowerShell that is $true when Penpot's backend answers (its API returns 502 while it boots). */
const PENPOT_OK = '$(try { $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 http://localhost:9001/api/rpc/command/get-profile; $true } catch { [bool]($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -lt 500) })';
const PENPOT_UP = `if (${PENPOT_OK}) { exit 0 } else { exit 1 }`;

const RECIPES: Record<string, Recipe> = {
  node: { steps: [winget('OpenJS.NodeJS.LTS', 'Node.js LTS (includes npm)', 'node --version')] },
  git: { steps: [winget('Git.Git', 'Git', 'git --version')] },
  claude: {
    steps: [{ ...npm(['install', '-g', '@anthropic-ai/claude-code'], 'Claude Code', 'claude --version'),
      update: npm(['install', '-g', '@anthropic-ai/claude-code@latest'], '').cmd,
      probe: { npm: '@anthropic-ai/claude-code', installed: 'claude --version' } }],
    note: 'Then sign in once: open a terminal, run claude, then /login.',
  },
  docker: {
    steps: [winget('Docker.DockerDesktop', 'Docker Desktop', 'docker --version')],
    note: 'Docker Desktop needs WSL2 and usually a restart of Windows before it runs. See .claude/cicd/README.md.',
  },
  minikube: { steps: [winget('Kubernetes.minikube', 'minikube', 'minikube version --short')] },
  kubectl: { steps: [winget('Kubernetes.kubectl', 'kubectl', 'kubectl version --client')] },
  java: { steps: [winget('EclipseAdoptium.Temurin.21.JDK', 'Java 21 (Temurin JDK)', 'java -version')] },
  python: { steps: [winget('Python.Python.3.12', 'Python 3.12', 'python --version')] },
  'penpot-server': {
    verb: 'Start',
    steps: [
      { label: 'Start the Penpot containers (the first start downloads about 2-3 GB)',
        cmd: ['docker', 'compose', '-p', 'penpot', '-f', '.claude/penpot/docker-compose.yaml', 'up', '-d'],
        check: `powershell -NoProfile -Command "${PENPOT_UP}"` },
      { label: 'Wait for Penpot to answer at http://localhost:9001 (up to 5 minutes)',
        cmd: ['powershell', '-NoProfile', '-Command',
          `$end = (Get-Date).AddMinutes(5); $n = 0; while ((Get-Date) -lt $end) { if (${PENPOT_OK}) { 'Penpot is answering.'; exit 0 }; $n++; if ($n % 6 -eq 1) { 'Penpot is still starting...' }; Start-Sleep 5 }; 'Penpot did not answer within 5 minutes. See: docker logs penpot-penpot-backend-1'; exit 1`],
        check: `powershell -NoProfile -Command "${PENPOT_UP}"` },
    ],
    note: 'First time only: register a profile at http://localhost:9001, then enter it under Integrations, Penpot, and press Test.',
  },
  'docker-engine': {
    verb: 'Start',
    steps: [
      { label: 'Open Docker Desktop',
        cmd: ['powershell', '-NoProfile', '-Command', "Start-Process (Join-Path $env:ProgramFiles 'Docker\\Docker\\Docker Desktop.exe')"],
        check: 'docker info --format "{{.ServerVersion}}"' },
      { label: 'Wait for the Docker engine (up to 3 minutes)',
        cmd: ['powershell', '-NoProfile', '-Command',
          "$end = (Get-Date).AddMinutes(3); while ((Get-Date) -lt $end) { docker info --format '{{.ServerVersion}}' *> $null; if ($LASTEXITCODE -eq 0) { 'Docker engine is running.'; exit 0 }; Start-Sleep 5 }; 'Docker did not start within 3 minutes. Open Docker Desktop and look at its status.'; exit 1"],
        check: 'docker info --format "{{.ServerVersion}}"' },
    ],
  },
  cluster: {
    verb: 'Start',
    steps: [{ label: 'Start the minikube cluster (cicd.ps1 start; 2-5 minutes the first time)', cmd: ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', '.claude/cicd/cicd.ps1', 'start'] }],
    note: 'The cluster takes memory while it runs (see CICD_MEMORY under Integrations, CI/CD).',
  },
  gateway: {
    verb: 'Start',
    steps: [{ label: 'Start the environment gateway (cicd.ps1 gateway start)', cmd: ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', '.claude/cicd/cicd.ps1', 'gateway', 'start'] }],
    note: 'Environments get fixed addresses http://<env>.<project>.localhost:8088.',
  },
  'unleash-server': {
    verb: 'Start',
    steps: [{ label: 'Install or update the Unleash server in the cluster (cicd.ps1 flags)', cmd: ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', '.claude/cicd/cicd.ps1', 'flags'] }],
    note: 'It prints UNLEASH_URL and the admin token: enter them under Integrations, Unleash.',
  },
  mermaid: { steps: [npm(['ci', '--prefix', '.claude/mermaid'], 'Mermaid renderer (npm ci in .claude/mermaid)')] },
  security: {
    steps: [
      winget('Gitleaks.Gitleaks', 'Gitleaks', 'gitleaks version'),
      winget('AquaSecurity.Trivy', 'Trivy', 'trivy --version'),
      winget('Python.Python.3.12', 'Python 3.12 (for Semgrep)', 'python --version'),
      { label: 'Semgrep', cmd: ['python', '-m', 'pip', 'install', '--user', 'semgrep'], check: 'semgrep --version',
        update: ['python', '-m', 'pip', 'install', '--user', '--upgrade', 'semgrep'] },
      winget('EclipseAdoptium.Temurin.21.JRE', 'Java 21 runtime (for ZAP)', 'java -version'),
      winget('ZAP.ZAP', 'OWASP ZAP'),
    ],
    note: 'Semgrep on Windows is beta; if it misbehaves the scan skips it. Trivy downloads its database on first run.',
  },
};

/** What the page shows before you press Install. */
export function installInfo(id: string) {
  const r = RECIPES[id];
  const upd = r ? r.steps.filter((s) => s.update) : [];
  return {
    installable: !!r,
    installSteps: r ? r.steps.map((s) => `${s.label}: ${display(s.cmd)}`) : [],
    updatable: upd.length > 0,
    updateSteps: upd.map((s) => `${s.label}: ${display(s.update!)}`),
    installNote: r?.note ?? null,
    installVerb: r?.verb ?? 'Install',
  };
}
const display = (cmd: string[]) => (cmd[0] === 'cmd.exe' ? cmd.slice(4) : cmd).join(' ');

// ---- available updates ----------------------------------------------------------------------

/**
 * available: a newer version exists. current: already the latest. unmanaged: installed some other
 * way than winget, so winget cannot update it. unknown: the check could not tell.
 */
export type UpdateStatus = 'available' | 'current' | 'unmanaged' | 'unknown';
export interface UpdateState { status: UpdateStatus; installed: string | null; latest: string | null }
export interface UpdateReport { checkedAt: string | null; checking: boolean; items: Record<string, UpdateState> }

const stepUpdates = new Map<string, UpdateState>(); // key: probe target
let report: UpdateReport = { checkedAt: null, checking: false, items: {} };
let inFlight: Promise<UpdateReport> | null = null;
const UPDATE_TTL = 30 * 60_000;
const probeKey = (p: NonNullable<Step['probe']>) => ('winget' in p ? `winget:${p.winget}` : `npm:${p.npm}`);

const NOT_FOUND = 0x8a150014; // winget: no installed package matches

/** One step: is a newer version there? Never throws. */
/**
 * "Git  Git.Git 2.53.0  2.56.1 [winget]", the row just above "N upgrades available.". Null unless
 * both versions are there: winget's answers vary, and "available" is only said when it names one.
 */
export function parseUpgradeRow(stdout: string): { installed: string; latest: string } | null {
  const lines = stdout.replace(ANSI, '').split(/\r?\n/).map((l) => l.split('\r').at(-1)!.trim()).filter(Boolean);
  const at = lines.findIndex((l) => /^\d+ upgrades? available/i.test(l));
  if (at < 1) return null;
  const row = lines[at - 1].split(/\s+/);
  if (row.at(-1)?.toLowerCase() === 'winget') row.pop();
  const [installed, latest] = [row.at(-2), row.at(-1)];
  const ver = /^[<>]?\s*\d+(\.\d+)*/;
  return installed && latest && ver.test(installed) && ver.test(latest) && installed !== latest ? { installed, latest } : null;
}

async function probeStep(p: NonNullable<Step['probe']>): Promise<UpdateState> {
  if ('winget' in p) {
    return new Promise((resolve) => {
      execFile('winget', ['list', '--id', p.winget, '-e', '--upgrade-available', '--source', 'winget', '--accept-source-agreements', '--disable-interactivity'],
        { windowsHide: true, timeout: 60_000, cwd: FACTORY_ROOT }, (err, stdout) => {
          const code = err ? (typeof (err as any).code === 'number' ? (err as any).code >>> 0 : -1) : 0;
          const found = parseUpgradeRow(stdout);
          if (code === 0 && found) return resolve({ status: 'available', ...found });
          if (code === NOT_FOUND || (code === 0 && /no installed package/i.test(stdout))) {
            // Not upgradable: either current, or not a winget install at all. Ask which.
            execFile('winget', ['list', '--id', p.winget, '-e', '--source', 'winget', '--disable-interactivity'],
              { windowsHide: true, timeout: 60_000 }, (err2) => {
                const c2 = err2 ? (typeof (err2 as any).code === 'number' ? (err2 as any).code >>> 0 : -1) : 0;
                resolve({ status: c2 === 0 ? 'current' : c2 === NOT_FOUND ? 'unmanaged' : 'unknown', installed: null, latest: null });
              });
            return;
          }
          resolve({ status: 'unknown', installed: null, latest: null });
        });
    });
  }
  try {
    const run = promisify(exec);
    const [{ stdout: latest }, { stdout: have }] = await Promise.all([
      run(`npm view ${p.npm} version`, { windowsHide: true, timeout: 60_000 }),
      run(p.installed, { windowsHide: true, timeout: 15_000 }),
    ]);
    const l = latest.trim();
    const h = have.match(/\d+\.\d+\.\d+/)?.[0] ?? null;
    if (!l || !h) return { status: 'unknown', installed: h, latest: l || null };
    return { status: h === l ? 'current' : 'available', installed: h, latest: l };
  } catch {
    return { status: 'unknown', installed: null, latest: null };
  }
}

/** Fold a recipe's steps into one answer: any update available wins, then unknown, then current. */
function itemState(r: Recipe): UpdateState | null {
  const states = r.steps.filter((s) => s.probe && s.update).map((s) => stepUpdates.get(probeKey(s.probe!))).filter((x): x is UpdateState => !!x);
  if (!states.length) return null;
  const avail = states.find((x) => x.status === 'available');
  if (avail) return states.length === 1 ? avail : { status: 'available', installed: null, latest: null };
  if (states.some((x) => x.status === 'unknown')) return { status: 'unknown', installed: null, latest: null };
  if (states.every((x) => x.status === 'unmanaged')) return states[0];
  return { status: 'current', installed: states[0].installed, latest: states[0].latest };
}

/**
 * Which installed tools have a newer version. Slow (winget asks per package), so it runs in the
 * background, one probe at a time, and is kept for half an hour unless asked again.
 */
export function checkUpdates(refresh = false): Promise<UpdateReport> {
  if (inFlight) return inFlight;
  const fresh = report.checkedAt && Date.now() - Date.parse(report.checkedAt) < UPDATE_TTL;
  if (fresh && !refresh) return Promise.resolve(report);
  report = { ...report, checking: true };
  const gen = generation;
  inFlight = (async () => {
    try {
      const probes = new Map<string, NonNullable<Step['probe']>>();
      for (const r of Object.values(RECIPES)) for (const st of r.steps) if (st.probe && st.update) probes.set(probeKey(st.probe), st.probe);
      const found = new Map<string, UpdateState>();
      for (const [key, p] of probes) found.set(key, await probeStep(p));
      // An install that finished meanwhile made these answers old: report them, but do not keep them.
      if (gen !== generation) return { ...report, checking: false };
      for (const [key, st] of found) stepUpdates.set(key, st);
      const items: Record<string, UpdateState> = {};
      for (const [id, r] of Object.entries(RECIPES)) { const st = itemState(r); if (st) items[id] = st; }
      report = { checkedAt: new Date().toISOString(), checking: false, items };
      return report;
    } catch {
      report = { ...report, checking: false };
      return report;
    } finally {
      // Always cleared, or every later check would wait on this one forever.
      inFlight = null;
    }
  })();
  return inFlight;
}
/** Bumped when an install or update ends: update answers from before it are stale. */
let generation = 0;
export const updateReport = () => report;

// ---- jobs -----------------------------------------------------------------------------------

export interface InstallJob {
  id: string;
  mode: 'install' | 'update';
  state: 'running' | 'done' | 'failed';
  startedAt: string;
  endedAt: string | null;
  steps: { label: string; state: 'pending' | 'running' | 'done' | 'skipped' | 'failed'; detail: string | null }[];
  log: string[];
  note: string | null;
}
const jobs = new Map<string, InstallJob>();
const MAX_LOG = 400;

export const installJob = (id: string) => jobs.get(id) ?? null;
/** When the last install or start ended (0 if none): a status read before then is stale. */
export const lastJobEnd = () => Math.max(0, ...[...jobs.values()].map((j) => (j.endedAt ? Date.parse(j.endedAt) : 0)));

/** Exit codes from winget that mean "nothing to do" or "done, restart to finish". */
const WINGET_OK: Record<number, string> = {
  0x8a15002b: 'already up to date',
  0x8a150061: 'already installed',
  0x8a150109: 'installed; restart Windows to finish',
  0x8a15010d: 'installed; restart Windows to finish',
};

/** Programs installed a moment ago are on the registry PATH, not this process's: pick them up. */
export async function refreshPath(): Promise<void> {
  if (process.platform !== 'win32') return;
  try {
    const { stdout } = await promisify(execFile)('powershell', ['-NoProfile', '-Command',
      "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"],
    { windowsHide: true, timeout: 15_000 });
    const key = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') ?? 'Path';
    const seen = new Set<string>();
    const merged = [...stdout.trim().split(';'), ...(process.env[key] ?? '').split(';')]
      .map((p) => p.trim()).filter((p) => p && !seen.has(p.toLowerCase()) && seen.add(p.toLowerCase()));
    process.env[key] = merged.join(';');
  } catch {
    /* keep the PATH we have */
  }
}

async function passes(check: string): Promise<boolean> {
  try {
    await promisify(exec)(check, { timeout: 15_000, windowsHide: true, cwd: FACTORY_ROOT });
    return true;
  } catch {
    return false;
  }
}

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
function push(job: InstallJob, text: string) {
  for (const raw of text.replace(ANSI, '').split('\n')) {
    // winget redraws a progress bar with \r: keep only the last drawing, and drop spinner frames.
    const line = raw.split('\r').filter((s) => s.trim()).at(-1)?.trimEnd() ?? '';
    if (!line || /^[\s\-\\|/█▒]+$/.test(line)) continue;
    job.log.push(line.slice(0, 300));
  }
  if (job.log.length > MAX_LOG) job.log.splice(0, job.log.length - MAX_LOG);
}

function runStep(job: InstallJob, cmd: string[]): Promise<{ ok: boolean; detail: string | null }> {
  return new Promise((resolve) => {
    push(job, `> ${display(cmd)}`);
    const child = spawn(cmd[0], cmd.slice(1), { cwd: FACTORY_ROOT, windowsHide: true, env: process.env });
    const timer = setTimeout(() => {
      push(job, 'Stopped after 20 minutes.');
      // End the whole tree: killing only the top process leaves its children (minikube, docker) running.
      if (process.platform === 'win32' && child.pid) execFile('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }, () => {});
      else child.kill();
    }, 20 * 60_000);
    child.stdout.on('data', (d) => push(job, String(d)));
    child.stderr.on('data', (d) => push(job, String(d)));
    child.on('error', (e) => { clearTimeout(timer); push(job, e.message); resolve({ ok: false, detail: `could not start ${cmd[0]}` }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve({ ok: true, detail: null });
      const known = code === null ? undefined : WINGET_OK[code >>> 0];
      if (cmd[0] === 'winget' && known) return resolve({ ok: true, detail: known });
      if (cmd[0] === 'winget' && cmd[1] === 'upgrade' && code !== null && (code >>> 0) === 0x8a150014) {
        return resolve({ ok: false, detail: 'not installed through winget; update it the way it was installed' });
      }
      resolve({ ok: false, detail: code === null ? 'stopped' : `exit code ${code}` });
    });
  });
}

export function startInstall(id: string, mode: 'install' | 'update' = 'install'): InstallJob {
  const r = RECIPES[id];
  if (!r) throw new HttpError(404, `"${id}" has no installer here; follow its install note instead`);
  // Updating runs each step's update command, unconditionally: the check only says it is installed.
  const recipe: Recipe = mode === 'update'
    ? { steps: r.steps.filter((s) => s.update && !(s.probe && ['current', 'unmanaged'].includes(stepUpdates.get(probeKey(s.probe))?.status ?? '')))
        .map((s) => ({ label: s.label, cmd: s.update! })) }
    : r;
  if (!recipe.steps.length) throw new HttpError(400, `"${id}" has nothing to update`);
  if (mode === 'update') for (const s of r.steps) if (s.probe) stepUpdates.delete(probeKey(s.probe));
  const busy = [...jobs.values()].find((j) => j.state === 'running');
  if (busy) throw new HttpError(409, `Installing ${busy.id} already; wait for it to finish`);

  const job: InstallJob = {
    id, mode, state: 'running', startedAt: new Date().toISOString(), endedAt: null,
    steps: recipe.steps.map((s) => ({ label: s.label, state: 'pending', detail: null })), log: [], note: recipe.note ?? null,
  };
  jobs.set(id, job);

  void (async () => {
    let failed = false;
    for (const [i, step] of recipe.steps.entries()) {
      const st = job.steps[i];
      await refreshPath();
      if (step.check && (await passes(step.check))) {
        st.state = 'skipped'; st.detail = 'already installed';
        push(job, `${step.label}: already installed, skipped.`);
        continue;
      }
      st.state = 'running';
      const r = await runStep(job, step.cmd);
      st.state = r.ok ? 'done' : 'failed';
      st.detail = r.detail;
      if (!r.ok) failed = true;
    }
    await refreshPath();
    // What this job installed or updated is no longer known; the rest of the last check still is.
    const { [id]: _done, ...others } = report.items;
    report = { ...report, items: others };
    generation++;
    job.state = failed ? 'failed' : 'done';
    job.endedAt = new Date().toISOString();
    push(job, failed ? 'Finished with errors.' : 'Finished.');
    if (!failed && mode === 'update') push(job, 'Programs that were running keep the old version until they restart.');
  })();
  return job;
}

/** For tests: swap a recipe. */
export function _setRecipe(id: string, recipe: Recipe | undefined) {
  if (recipe) RECIPES[id] = recipe; else delete RECIPES[id];
}
