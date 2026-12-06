import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FACTORY_ROOT } from './paths.js';
import { installInfo, installJob, lastJobEnd } from './install.js';

/**
 * Setup's Services: the self-hosted things the factory talks to while it runs, and whether each is
 * up right now. Cluster facts come from the factory's own client (`cicd.ps1 test`, `cicd.ps1 gateway
 * status`), never from calling docker/kubectl/minikube here; plain web servers are asked over HTTP.
 *
 * `cicd.ps1 test` takes a while (it asks minikube and the cluster), so the page loads first and
 * asks for this afterwards; the answer is kept for a minute.
 */

export type ServiceState = 'up' | 'down' | 'unknown';
interface Service {
  id: string;
  name: string;
  level: 'required' | 'recommended' | 'optional';
  purpose: string;
  docs: string;
  /** where a person opens it, if it has a page */
  url?: string;
  /** shown when it is down and there is no Start button */
  howToStart?: string;
}

const SERVICES: Service[] = [
  { id: 'docker-engine', name: 'Docker engine', level: 'recommended', docs: '.claude/cicd/README.md',
    purpose: 'Docker Desktop running: needed for the cluster, Penpot and image builds.' },
  { id: 'cluster', name: 'minikube cluster', level: 'recommended', docs: '.claude/cicd/README.md',
    purpose: 'The one-node cluster holding the dev, qa, uat and prod environments. A deploy also starts it.' },
  { id: 'tekton', name: 'Tekton build engine', level: 'optional', docs: '.claude/cicd/README.md',
    purpose: 'In-cluster builds (kaniko) and promotions. Without it builds use the docker engine, which also works.',
    howToStart: 'Install Tekton Pipelines and the minikube registry add-on: see .claude/cicd/README.md.' },
  { id: 'gateway', name: 'Environment gateway', level: 'optional', docs: 'docs/decisions/0005-environment-links-in-the-console.md',
    purpose: 'Fixed addresses http://<env>.<project>.localhost:8088 for every deployed environment.' },
  { id: 'unleash-server', name: 'Unleash server', level: 'optional', docs: '.claude/unleash/README.md',
    purpose: 'The shared feature-flag server, for projects that use flags. Start installs or updates it in the cluster.' },
  { id: 'penpot-server', name: 'Penpot server', level: 'optional', docs: '.claude/penpot/README.md', url: 'http://localhost:9001',
    purpose: 'The self-hosted Penpot the UX designs are published to (Docker, outside minikube). Its login is set under Integrations.' },
];

export interface ServiceStatus {
  id: string; name: string; level: Service['level']; purpose: string; docs: string; url: string | null;
  state: ServiceState; detail: string; howToStart: string | null;
  /** false when what it needs is down: Start would only hang */
  startable: boolean;
}
export interface ServicesReport { checkedAt: string | null; checking: boolean; services: (ServiceStatus & ReturnType<typeof installInfo> & { installJob: ReturnType<typeof installJob> })[] }

const TTL = 60_000;
/** After minikube hung, wait this long before asking it again on our own (Check again still asks now). */
const TTL_AFTER_HANG = 5 * 60_000;
let lastTimedOut = false;
let cached: { at: number; services: ServiceStatus[] } | null = null;
let inFlight: Promise<ServiceStatus[]> | null = null;

/** Long enough for a healthy cluster (a few seconds), short enough not to leave the page waiting. */
const CICD_TIMEOUT = 45_000;

/**
 * Run a factory client and keep whatever it printed. On timeout the whole process tree is ended:
 * killing only PowerShell leaves a hung `minikube status` behind, and one per check piles up.
 */
export function runClient(script: string, args: string[], timeout: number): Promise<{ ok: boolean; out: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const file = join(FACTORY_ROOT, script);
    if (!existsSync(file)) return resolve({ ok: false, out: `${script} not found`, timedOut: false });
    const child = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, ...args], { cwd: FACTORY_ROOT, windowsHide: true });
    let out = '';
    let timedOut = false;
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) execFile('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }, () => {});
      else child.kill('SIGKILL');
    }, timeout);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      resolve({ ok: ok && !timedOut, out: out.replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''), timedOut });
    };
    child.on('error', () => done(false));
    child.on('close', (code) => done(code === 0));
  });
}

/** Any answer below 500 within a few seconds counts as up. */
async function answers(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: 'manual' });
    return res.status < 500;
  } catch {
    return false;
  }
}

/** The Unleash address from its config file, or the one `cicd.ps1 flags` installs at. */
async function unleashUrl(): Promise<string> {
  const p = join(FACTORY_ROOT, '.claude', 'unleash', 'config.local.ps1');
  if (existsSync(p)) {
    const m = (await readFile(p, 'utf8')).match(/^\s*\$env:UNLEASH_URL\s*=\s*['"]([^'"]+)['"]/m);
    if (m) return m[1].replace(/\/+$/, '');
  }
  return 'http://127.0.0.1:30242';
}

/** One line of `cicd.ps1 test` output, as a state. */
export function fromCicdTest(out: string, timedOut = false) {
  const line = (re: RegExp) => out.split(/\r?\n/).find((l) => re.test(l))?.trim() ?? '';
  const docker = line(/docker daemon/i);
  const cluster = line(/minikube cluster/i);
  const engine = line(/- engine:/i);
  const pick = (l: string, up: RegExp, down: RegExp): ServiceState => (up.test(l) ? 'up' : down.test(l) ? 'down' : 'unknown');
  return {
    docker: { state: pick(docker, /^OK\b/, /^(NOT RUNNING|MISSING)\b/), detail: docker || 'docker was not checked' },
    cluster: cluster
      ? { state: pick(cluster, /^OK\b/, /^STOPPED\b/), detail: cluster }
      : timedOut
        // The test got past docker but minikube never answered: the node container is up but stuck.
        ? { state: 'down' as const, detail: `minikube did not answer within ${CICD_TIMEOUT / 1000} s: the node may be overloaded or stuck` }
        : { state: 'unknown' as const, detail: 'the cluster was not checked (is minikube installed?)' },
    tekton: {
      state: /engine: tekton/i.test(engine) ? ('up' as const) : /missing/i.test(engine) ? ('down' as const) : ('unknown' as const),
      detail: engine.replace(/^(OK|NOTE) - /, '') || 'not checked',
    },
  };
}

async function probeAll(): Promise<ServiceStatus[]> {
  const uUrl = await unleashUrl();
  const [test, gateway, unleash, penpot] = await Promise.all([
    runClient('.claude/cicd/cicd.ps1', ['test'], CICD_TIMEOUT),
    runClient('.claude/cicd/cicd.ps1', ['gateway', 'status'], 60_000),
    answers(`${uUrl}/health`),
    // The Penpot page answers while its backend still boots; its API returns 502 until it is up.
    answers('http://localhost:9001/api/rpc/command/get-profile'),
  ]);
  const t = fromCicdTest(test.out, test.timedOut);
  lastTimedOut = test.timedOut;
  const gw = gateway.out.match(/^(UP|DOWN)\b\s*(\d+)?/m);
  const state: Record<string, { state: ServiceState; detail: string; url?: string }> = {
    'docker-engine': t.docker,
    cluster: t.cluster,
    tekton: t.tekton,
    gateway: gw
      ? { state: gw[1] === 'UP' ? 'up' : 'down', detail: gw[1] === 'UP' ? `answering on port ${gw[2]}` : 'not running', url: undefined }
      : { state: 'unknown', detail: gateway.out.trim().split(/\r?\n/).at(-1)?.slice(0, 200) ?? 'not checked' },
    'unleash-server': { state: unleash ? 'up' : 'down', detail: unleash ? `healthy at ${uUrl}` : `no answer at ${uUrl}/health`, url: unleash ? uUrl : undefined },
    'penpot-server': { state: penpot ? 'up' : 'down', detail: penpot ? 'answering at http://localhost:9001' : 'no answer at http://localhost:9001' },
  };
  // A Start that cannot work is not offered: it would only hang on the same thing that is down.
  // cicd.ps1 start / gateway start / flags all ask minikube first, and need Docker.
  const dockerUp = t.docker.state === 'up';
  const clusterUp = t.cluster.state === 'up';
  const stuck = test.timedOut && t.cluster.state === 'down';
  const blocked: Record<string, string | null> = {
    'docker-engine': null,
    cluster: !dockerUp ? 'Start the Docker engine first.'
      : stuck ? 'minikube is not answering, so starting it would hang too. In a terminal: minikube stop, then .claude/cicd/cicd.ps1 start. That restarts every environment, so wait until no run is deploying.'
      : null,
    gateway: clusterUp ? null : 'Needs the minikube cluster running first.',
    'unleash-server': clusterUp ? null : 'Needs the minikube cluster running first.',
    'penpot-server': dockerUp ? null : 'Start the Docker engine first.',
    // Tekton can only be asked about once the cluster answers.
    tekton: clusterUp ? null : 'Known once the minikube cluster is running.',
  };
  return SERVICES.map((s) => ({
    id: s.id, name: s.name, level: s.level, purpose: s.purpose, docs: s.docs,
    url: state[s.id].state === 'up' ? (state[s.id].url ?? s.url ?? null) : null,
    state: state[s.id].state, detail: state[s.id].detail,
    startable: !blocked[s.id],
    howToStart: blocked[s.id] ?? s.howToStart ?? null,
  }));
}

/** The services and their states: cached for a minute, one check at a time, never throws. */
export async function getServices(refresh = false): Promise<ServicesReport> {
  const ttl = lastTimedOut ? TTL_AFTER_HANG : TTL;
  if (!inFlight && (refresh || !cached || Date.now() - cached.at > ttl || lastJobEnd() > cached.at)) {
    inFlight = probeAll()
      .then((services) => { cached = { at: Date.now(), services }; return services; })
      .catch(() => cached?.services ?? [])
      .finally(() => { inFlight = null; });
  }
  if (inFlight) await inFlight;
  const services = (cached?.services ?? []).map((s) => ({ ...s, ...installInfo(s.id), installJob: installJob(s.id) }));
  return { checkedAt: cached ? new Date(cached.at).toISOString() : null, checking: false, services };
}
