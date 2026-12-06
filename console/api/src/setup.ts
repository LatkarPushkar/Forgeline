import { exec } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { FACTORY_ROOT } from './paths.js';
import { HttpError } from './projects.js';
import { installInfo, installJob } from './install.js';
import { runClient } from './services.js';

/**
 * The Setup page: everything the factory needs on this machine, what is missing, and a way to fix it.
 *
 *  - Prerequisites: command-line tools, detected by asking each for its version.
 *  - Integrations: each keeps its settings in .claude/<id>/config.local.ps1 (gitignored), the same
 *    file its client script reads. Saving rewrites only the lines it changes; comments survive.
 *  - Tooling: no settings, only a check (the client's own `test` command).
 *
 * Secret values never leave this server: the page gets "set, ends in ...ab12" and sends a new value
 * only when the human types one.
 */

export type Level = 'required' | 'recommended' | 'optional';
export interface Field { key: string; label: string; required: boolean; secret?: boolean; hint?: string; placeholder?: string }
interface Integration {
  id: string;
  name: string;
  level: Level;
  purpose: string;
  /** reply at the pre-flight that runs the pipeline without it */
  skip?: string;
  fields: Field[];
  /** the client script whose `test` command checks it */
  test?: { script: string; note?: string };
  docs: string;
}
interface Tool {
  id: string;
  name: string;
  level: Level;
  purpose: string;
  test?: { script: string; note?: string };
  /** a file whose presence means it is installed */
  present?: string;
  /** a server: its address, and what must answer (below 500) for it to count as running */
  url?: string;
  probe?: string;
  install: string;
  docs: string;
}
interface Prereq { id: string; name: string; level: Level; neededFor: string; cmd: string; install: string }

const PREREQS: Prereq[] = [
  { id: 'node', name: 'Node.js', level: 'required', neededFor: 'This console (Forgeline), brownfield and task-mode scripts', cmd: 'node --version', install: 'winget install OpenJS.NodeJS.LTS' },
  { id: 'npm', name: 'npm', level: 'required', neededFor: 'Installing the Console, Mermaid and generated projects', cmd: 'npm --version', install: 'Comes with Node.js' },
  { id: 'git', name: 'Git', level: 'required', neededFor: 'Every generated project is a git repo', cmd: 'git --version', install: 'winget install Git.Git' },
  { id: 'powershell', name: 'Windows PowerShell', level: 'required', neededFor: 'All integration clients (.claude/*/*.ps1)', cmd: 'powershell -NoProfile -Command "$PSVersionTable.PSVersion.ToString()"', install: 'Built into Windows' },
  { id: 'claude', name: 'Claude Code', level: 'required', neededFor: 'Runs the factory agents', cmd: 'claude --version', install: 'npm install -g @anthropic-ai/claude-code' },
  { id: 'docker', name: 'Docker', level: 'recommended', neededFor: 'Deploys, Penpot and the OWASP ZAP scan', cmd: 'docker --version', install: 'Install Docker Desktop (see .claude/cicd/README.md)' },
  { id: 'minikube', name: 'minikube', level: 'recommended', neededFor: 'The dev, qa, uat and prod environments', cmd: 'minikube version --short', install: 'winget install Kubernetes.minikube' },
  { id: 'kubectl', name: 'kubectl', level: 'recommended', neededFor: 'Deploying to the minikube cluster', cmd: 'kubectl version --client', install: 'winget install Kubernetes.kubectl' },
  { id: 'java', name: 'Java', level: 'optional', neededFor: 'OWASP ZAP (Java 17+) and Java projects', cmd: 'java -version', install: 'winget install EclipseAdoptium.Temurin.21.JDK' },
  { id: 'python', name: 'Python', level: 'optional', neededFor: 'Python projects and coverage.py', cmd: 'python --version', install: 'winget install Python.Python.3.12' },
];

const INTEGRATIONS: Integration[] = [
  {
    id: 'jira', name: 'Jira', level: 'recommended', skip: 'skip jira', docs: '.claude/jira/README.md',
    purpose: 'Epics, stories, sub-tasks and bugs on a Kanban board, one Jira project per factory project.',
    test: { script: '.claude/jira/jira.ps1' },
    fields: [
      { key: 'JIRA_SITE', label: 'Site URL', required: true, placeholder: 'https://yourcompany.atlassian.net', hint: 'No trailing slash.' },
      { key: 'JIRA_EMAIL', label: 'Account email', required: true, placeholder: 'you@example.com' },
      { key: 'JIRA_API_TOKEN', label: 'API token', required: true, secret: true, hint: 'id.atlassian.com, Security, API tokens.' },
      { key: 'JIRA_PROJECT_KEY', label: 'Fallback project key', required: true, placeholder: 'PROJ', hint: 'Used only when the token cannot create projects.' },
      { key: 'JIRA_SUBTASK_TYPE', label: 'Sub-task type name', required: false, placeholder: 'Sub-task', hint: 'Only if your site names it differently.' },
    ],
  },
  {
    id: 'confluence', name: 'Confluence', level: 'optional', skip: 'skip confluence', docs: '.claude/confluence/README.md',
    purpose: 'One space per project with every agent document. Uses the Jira credentials unless you set others here.',
    test: { script: '.claude/confluence/confluence.ps1' },
    fields: [
      { key: 'CONFLUENCE_SITE', label: 'Site URL', required: false, placeholder: 'Same as Jira', hint: 'Leave all three empty to reuse Jira.' },
      { key: 'CONFLUENCE_EMAIL', label: 'Account email', required: false },
      { key: 'CONFLUENCE_API_TOKEN', label: 'API token', required: false, secret: true },
    ],
  },
  {
    id: 'bitbucket', name: 'Bitbucket', level: 'recommended', skip: 'skip bitbucket', docs: '.claude/bitbucket/README.md',
    purpose: 'A private repository per project, every pipeline commit pushed, with Pipelines CI.',
    test: { script: '.claude/bitbucket/bitbucket.ps1' },
    fields: [
      { key: 'BITBUCKET_WORKSPACE', label: 'Workspace id', required: true, hint: 'The part after bitbucket.org/ in your repo URLs.' },
      { key: 'BITBUCKET_USERNAME', label: 'Username or Atlassian email', required: true, hint: 'Use your email with an Atlassian API token.' },
      { key: 'BITBUCKET_APP_PASSWORD', label: 'Scoped API token', required: true, secret: true, hint: 'A token WITH SCOPES for Bitbucket; an unscoped token gets 401.' },
      { key: 'BITBUCKET_PROJECT_KEY', label: 'Default project key', required: false },
    ],
  },
  {
    id: 'grafana', name: 'Grafana Cloud', level: 'optional', skip: 'skip grafana', docs: '.claude/grafana/README.md',
    purpose: 'Pipeline telemetry and agent cost, plus app dashboards per project.',
    test: { script: '.claude/grafana/grafana.ps1' },
    fields: [
      { key: 'GRAFANA_URL', label: 'Stack URL', required: true, placeholder: 'https://yourstack.grafana.net' },
      { key: 'GRAFANA_TOKEN', label: 'Service account token', required: true, secret: true, hint: 'Role: Editor.' },
      { key: 'GRAFANA_LOKI_URL', label: 'Loki push URL', required: true, placeholder: 'https://logs-prod-0xx.grafana.net' },
      { key: 'GRAFANA_LOKI_USER', label: 'Loki user (number)', required: true },
      { key: 'GRAFANA_LOKI_TOKEN', label: 'Loki token (logs:write)', required: true, secret: true },
      { key: 'GRAFANA_PROM_URL', label: 'Prometheus remote_write URL', required: false, hint: 'Optional: metrics from deployed apps.' },
      { key: 'GRAFANA_PROM_USER', label: 'Prometheus user (number)', required: false },
      { key: 'GRAFANA_PUSH_TOKEN', label: 'Metrics token (metrics:write)', required: false, secret: true },
    ],
  },
  {
    id: 'penpot', name: 'Penpot', level: 'optional', skip: 'skip penpot', docs: '.claude/penpot/README.md',
    purpose: 'Self-hosted design canvas where the UX designs are published for people to iterate on.',
    test: { script: '.claude/penpot/penpot.ps1', note: 'Penpot must be running: docker compose -p penpot -f .claude/penpot/docker-compose.yaml up -d' },
    fields: [
      { key: 'PENPOT_URL', label: 'Penpot URL', required: true, placeholder: 'http://localhost:9001' },
      { key: 'PENPOT_EMAIL', label: 'Login email', required: true },
      { key: 'PENPOT_PASSWORD', label: 'Password', required: true, secret: true },
    ],
  },
  {
    id: 'slack', name: 'Slack', level: 'optional', skip: 'skip slack', docs: '.claude/slack/README.md',
    purpose: 'Pings you at every decision point; you can answer in the thread instead of the terminal.',
    test: { script: '.claude/slack/slack.ps1', note: 'The test posts "Factory Slack integration connected." to the channel.' },
    fields: [
      { key: 'SLACK_BOT_TOKEN', label: 'Bot token', required: true, secret: true, placeholder: 'xoxb-...' },
      { key: 'SLACK_CHANNEL', label: 'Channel id', required: true, placeholder: 'C01234567', hint: 'Invite the bot to the channel first.' },
      { key: 'SLACK_MENTION', label: 'Mention', required: false, placeholder: '<@U012345>', hint: 'To be @-pinged on blocking gates.' },
      { key: 'SLACK_TEAM_DOMAIN', label: 'Team domain', required: false },
    ],
  },
  {
    id: 'posthog', name: 'PostHog', level: 'optional', skip: 'skip posthog', docs: '.claude/posthog/README.md',
    purpose: 'Product analytics wired into every generated web app.',
    test: { script: '.claude/posthog/posthog.ps1' },
    fields: [
      { key: 'POSTHOG_PROJECT_KEY', label: 'Project API key', required: true, placeholder: 'phc_...', hint: 'A public client key.' },
      { key: 'POSTHOG_HOST', label: 'App host', required: false, placeholder: 'https://us.posthog.com' },
      { key: 'POSTHOG_INGEST_HOST', label: 'Ingest host', required: false, placeholder: 'https://us.i.posthog.com' },
      { key: 'POSTHOG_PERSONAL_KEY', label: 'Personal API key', required: false, secret: true, placeholder: 'phx_...' },
    ],
  },
  {
    id: 'unleash', name: 'Unleash (feature flags)', level: 'optional', skip: 'skip flags', docs: '.claude/unleash/README.md',
    purpose: 'Runtime feature flags for projects that opt in. `cicd.ps1 flags` installs the server and prints both values.',
    test: { script: '.claude/unleash/unleash.ps1', note: 'Needs the minikube cluster with Unleash installed.' },
    fields: [
      { key: 'UNLEASH_URL', label: 'Server URL', required: true, placeholder: 'http://127.0.0.1:30242' },
      { key: 'UNLEASH_ADMIN_TOKEN', label: 'Admin token', required: true, secret: true },
    ],
  },
  {
    id: 'cicd', name: 'CI/CD and minikube', level: 'recommended', skip: 'skip deploy', docs: '.claude/cicd/README.md',
    purpose: 'Builds each project once and promotes it through dev, qa, uat and prod. All settings are optional tuning.',
    test: { script: '.claude/cicd/cicd.ps1', note: 'Checks Docker, minikube and kubectl.' },
    fields: [
      { key: 'MINIKUBE_PROFILE', label: 'minikube profile', required: false, placeholder: 'minikube' },
      { key: 'CICD_MEMORY', label: 'Cluster memory (MB)', required: false, placeholder: '4096', hint: 'First minikube start only.' },
      { key: 'CICD_CPUS', label: 'Cluster CPUs', required: false, placeholder: '2' },
      { key: 'CICD_ROLLOUT_TIMEOUT', label: 'Rollout timeout (s)', required: false, placeholder: '180' },
    ],
  },
];

const TOOLS: Tool[] = [
  {
    id: 'mermaid', name: 'Mermaid renderer', level: 'optional', docs: '.claude/confluence/README.md',
    purpose: 'Renders diagrams as images on Confluence pages; without it they show as code blocks.',
    present: '.claude/mermaid/node_modules/.bin/mmdc.cmd', install: 'npm ci --prefix .claude/mermaid',
  },
  {
    id: 'security', name: 'Security scanners', level: 'recommended', docs: '.claude/security/README.md',
    purpose: 'Gitleaks, Semgrep, Trivy and OWASP ZAP. A missing scanner is skipped, never treated as clean.',
    test: { script: '.claude/security/scan.ps1' }, install: 'See .claude/security/README.md',
  },
  {
    id: 'lighthouse', name: 'Lighthouse', level: 'optional', docs: '.claude/quality/README.md',
    purpose: 'Accessibility and SEO budgets per wave for projects with web pages.',
    test: { script: '.claude/quality/lighthouse.ps1' }, install: 'Needs npx and a Chromium browser',
  },
  {
    id: 'help', name: 'Help screenshots', level: 'optional', docs: '.claude/help/README.md',
    purpose: 'Real screenshots of the live app for the in-app user guide.',
    test: { script: '.claude/help/screenshots.ps1' }, install: 'See .claude/help/README.md',
  },
];

// ---- config.local.ps1 -----------------------------------------------------------------------

// A quoted value may contain '#' (a Penpot URL with /#/dashboard); only a '#' after it starts a comment.
const LINE_RE = /^(\s*)(#\s*)?\$env:([A-Za-z0-9_]+)\s*=\s*('(?:[^']|'')*'|"[^"]*"|[^#]*?)\s*(#.*)?$/;

/** Unquote a PowerShell string literal: 'x' (with '' for '), or "x" (taken as written). */
function unquote(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2 && s[0] === "'" && s.at(-1) === "'") return s.slice(1, -1).replace(/''/g, "'");
  if (s.length >= 2 && s[0] === '"' && s.at(-1) === '"') return s.slice(1, -1);
  return s;
}
const quote = (v: string) => `'${v.replace(/'/g, "''")}'`;

/** The values a config file sets (commented-out lines do not count). */
export function readPs1(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(LINE_RE);
    if (m && !m[2]) out[m[3]] = unquote(m[4]);
  }
  return out;
}

/**
 * Apply changes to a config file's text. A string sets the value (on its existing line, on its
 * commented-out template line, or appended); null comments the line out. Everything else is kept.
 */
export function updatePs1(text: string, changes: Record<string, string | null>): string {
  const lines = text.length ? text.split(/\r?\n/) : [];
  const done = new Set<string>();
  // Set lines first, so a key that is both commented and set keeps its live line.
  for (const pass of ['live', 'commented'] as const) {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(LINE_RE);
      if (!m || !(m[3] in changes) || done.has(m[3])) continue;
      if ((pass === 'live') === Boolean(m[2])) continue;
      const v = changes[m[3]];
      if (v === null) {
        if (pass === 'live') lines[i] = `${m[1]}# $env:${m[3]} = ${m[4]}`;
      } else {
        lines[i] = `${m[1]}$env:${m[3]} = ${quote(v)}`;
      }
      done.add(m[3]);
    }
  }
  for (const [k, v] of Object.entries(changes)) if (!done.has(k) && v !== null) lines.push(`$env:${k} = ${quote(v)}`);
  return lines.join('\r\n').replace(/(\r\n)*$/, '\r\n');
}

const configPath = (id: string) => join(FACTORY_ROOT, '.claude', id, 'config.local.ps1');
async function readConfig(id: string): Promise<{ exists: boolean; values: Record<string, string> }> {
  const p = configPath(id);
  if (!existsSync(p)) return { exists: false, values: {} };
  return { exists: true, values: readPs1((await readFile(p, 'utf8')).replace(/^﻿/, '')) };
}

// ---- status ---------------------------------------------------------------------------------

export type State = 'ok' | 'partial' | 'missing' | 'inherited' | 'defaults';
export interface TestResult { verdict: 'pass' | 'warn' | 'fail'; output: string; at: string; exitCode: number | null }
const lastTests = new Map<string, TestResult>();

/** What a placeholder value from an example file looks like: never counted as set. */
const PLACEHOLDER_RE = /^(your-|paste-|<|https:\/\/(yourcompany|YOURCOMPANY|yourstack|yourco)\.|you@example\.com$|glsa_\.\.\.$|glc_\.\.\.$|phc_\.\.\.$|xoxb-\.\.\.$|ATATT\.\.\.$|PROJ$)/i;
const isSet = (v: string | undefined) => !!v && !!v.trim() && !PLACEHOLDER_RE.test(v.trim());

export function integrationState(fields: Field[], values: Record<string, string>): State {
  const req = fields.filter((f) => f.required);
  const setReq = req.filter((f) => isSet(values[f.key])).length;
  const anySet = fields.some((f) => isSet(values[f.key]));
  // Nothing required (CI/CD tuning): empty just means the defaults.
  if (req.length === 0) return anySet ? 'ok' : 'defaults';
  if (setReq === req.length) return 'ok';
  return setReq > 0 || anySet ? 'partial' : 'missing';
}

/** A local server is up when it answers at all (any status below 500) within a few seconds. */
async function answers(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'manual' });
    return res.status < 500;
  } catch {
    return false;
  }
}

const mask = (v: string) => (v.length <= 4 ? 'set' : `set, ends in …${v.slice(-4)}`);

export async function getSetup() {
  const run = promisify(exec);
  const prereqs = await Promise.all(
    PREREQS.map(async (p) => {
      try {
        const { stdout, stderr } = await run(p.cmd, { timeout: 10_000, windowsHide: true, cwd: FACTORY_ROOT });
        const line = `${stdout}\n${stderr}`.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
        return { ...p, found: true, version: line.slice(0, 120), ...installInfo(p.id), installJob: installJob(p.id) };
      } catch {
        return { ...p, found: false, version: null, ...installInfo(p.id), installJob: installJob(p.id) };
      }
    }),
  );

  const jira = await readConfig('jira');
  const integrations = await Promise.all(
    INTEGRATIONS.map(async (it) => {
      const cfg = await readConfig(it.id);
      let state = integrationState(it.fields, cfg.values);
      // Confluence with nothing of its own runs on the Jira credentials.
      // Without Jira either, it has nothing to run on.
      if (it.id === 'confluence' && (state === 'missing' || state === 'defaults')) {
        state = integrationState(INTEGRATIONS[0].fields, jira.values) === 'ok' ? 'inherited' : 'missing';
      }
      const fields = it.fields.map((f) => {
        const v = cfg.values[f.key];
        const set = isSet(v);
        return { ...f, set, value: f.secret ? null : set ? v : '', display: f.secret ? (set ? mask(v!) : '') : null };
      });
      const missing = fields.filter((f) => f.required && !f.set).map((f) => f.label);
      return {
        id: it.id, name: it.name, level: it.level, purpose: it.purpose, skip: it.skip ?? null, docs: it.docs,
        file: `.claude/${it.id}/config.local.ps1`, fileExists: cfg.exists, state, missing, fields,
        testable: !!it.test, testNote: it.test?.note ?? null, lastTest: lastTests.get(it.id) ?? null,
      };
    }),
  );

  const tools = await Promise.all(TOOLS.map(async (t) => ({
    id: t.id, name: t.name, level: t.level, purpose: t.purpose, install: t.install, docs: t.docs,
    kind: t.url ? ('server' as const) : ('tool' as const), url: t.url ?? null,
    present: t.url ? await answers(t.probe ?? t.url) : t.present ? existsSync(join(FACTORY_ROOT, t.present)) : null,
    testable: !!t.test, testNote: t.test?.note ?? null, lastTest: lastTests.get(t.id) ?? null,
    ...installInfo(t.id), installJob: installJob(t.id),
  })));

  return { checkedAt: new Date().toISOString(), prereqs, integrations, tools };
}

// ---- save and test --------------------------------------------------------------------------

export async function saveIntegration(id: string, values: unknown): Promise<void> {
  const it = INTEGRATIONS.find((x) => x.id === id);
  if (!it) throw new HttpError(404, `No integration "${id}"`);
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new HttpError(400, 'Send { values: { KEY: "value" | null } }');
  const changes: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(values as Record<string, unknown>)) {
    if (!it.fields.some((f) => f.key === k)) throw new HttpError(400, `${k} is not a ${it.name} setting`);
    if (v === null) { changes[k] = null; continue; }
    if (typeof v !== 'string') throw new HttpError(400, `${k} must be a string`);
    const s = v.trim();
    if (/[\r\n\0]/.test(s)) throw new HttpError(400, `${k} cannot contain line breaks`);
    if (s.length > 4000) throw new HttpError(400, `${k} is too long`);
    changes[k] = s === '' ? null : s;
  }
  if (!Object.keys(changes).length) return;

  const p = configPath(id);
  let text = '';
  if (existsSync(p)) text = (await readFile(p, 'utf8')).replace(/^﻿/, '');
  else if (existsSync(`${p}.example`)) text = (await readFile(`${p}.example`, 'utf8')).replace(/^﻿/, '');
  const tmp = `${p}.tmp-${process.pid}`;
  await writeFile(tmp, updatePs1(text, changes), 'utf8');
  await rename(tmp, p);
  lastTests.delete(id);
}

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

export async function testItem(id: string): Promise<TestResult> {
  const def = INTEGRATIONS.find((x) => x.id === id)?.test ?? TOOLS.find((x) => x.id === id)?.test;
  if (!def) throw new HttpError(404, `"${id}" has no test`);
  const script = join(FACTORY_ROOT, def.script);
  if (!existsSync(script)) throw new HttpError(404, `${def.script} not found`);
  // runClient ends the whole process tree on timeout (a stuck cluster otherwise leaves minikube behind).
  const r = await runClient(def.script, ['test'], 120_000);
  const output = (r.out.trim() + (r.timedOut ? '\nStopped after 120 s without finishing.' : '')).trim().slice(-8000);
  const warn = /^(MISSING|NOT RUNNING|STOPPED|WARN|WARNING|SKIPPED)\b/im.test(output);
  const result: TestResult = { verdict: !r.ok ? 'fail' : warn ? 'warn' : 'pass', output, at: new Date().toISOString(), exitCode: r.ok ? 0 : null };
  lastTests.set(id, result);
  return result;
}
