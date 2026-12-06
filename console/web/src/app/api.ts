import { computed, Injectable, signal } from '@angular/core';
import { Subject } from 'rxjs';

export interface Stage { id: string; label: string; state: 'done' | 'current' | 'todo' }
export interface Link { id: string; label: string; url: string }

export interface ProjectSummary {
  name: string;
  key: string | null;
  origin: 'greenfield' | 'brownfield';
  type: string | null;
  idea: string;
  techStack: string | null;
  updatedAt: string | null;
  stages: Stage[];
  currentStage: string;
  progressPct: number;
  finished: boolean;
  phaseNote: string;
  approvals: { id: string; label: string; approved: boolean }[];
  waves: Record<string, unknown>[];
  environments: string[];
  poolSize: number | null;
  poolSizePending: number | null;
  openBugs: { key: string; summary: string }[];
  retro: { cycle: number; flags: number; storiesSince: number } | null;
  counts: { epics: number; stories: number; bugs: number };
  featureFlags: string | null;
  fixAttempts: number;
  links: Link[];
}

export interface ProjectDetail extends ProjectSummary {
  docs: { path: string; title: string }[];
  hasPrototype: boolean;
  commits: { sha: string; subject: string; date: string }[];
  retroFlags: Record<string, unknown>[];
  notes: string[];
}

export interface Board {
  fetchedAt: string;
  columns: { status: string; stories: number; bugs: number; other: number }[];
  totals: { stories: number; storiesDone: number; bugsOpen: number };
  attention: { key: string; type: string; status: string; summary: string }[];
  issues: { key: string; type: string; status: string; priority: string; summary: string; labels: string[] }[];
}

/** Links to one environment's running app (docs/decisions/0005-environment-links-in-the-console.md) */
export interface EnvAccess {
  env: string;
  reached: boolean;
  /** fixed address through the shared gateway; live = answering right now */
  fixed: { url: string; live: boolean };
  /** a direct tunnel, if one is recorded */
  direct: { url: string; live: boolean } | null;
}
export interface EnvAccessState { gateway: { up: boolean; port: number }; environments: EnvAccess[] }

/** A change request on an adopted project run without Jira, and the human move it waits for */
export type ChangeMoveId = 'approve-baseline' | 'authorize' | 'rework' | 'deliver';
export interface ChangeItem { id: string; request: string; status: string; parkedReason: string | null; move: ChangeMoveId | null; reworkRounds: number; docs: string[] }
export interface ChangeList { brownfield: boolean; baselineApproved: boolean; baselineMove: ChangeMoveId | null; changes: ChangeItem[] }

/** A Kanban board for any project (console/api/src/kanban.ts) */
export interface KanbanCard { key: string; title: string; type: string; priority: string | null; labels: string[]; cameBack: boolean; note: string | null }
export interface Kanban { source: 'jira' | 'changes' | 'none'; fetchedAt: string; columns: { status: string; cards: KanbanCard[] }[]; message: string | null; jiraKey: string | null }

/** The knowledge graph built by brownfield/graph.mjs */
export interface GraphNode {
  id: string; type: 'file' | 'area' | 'symbol' | 'route' | 'requirement' | 'epic' | 'feature';
  path?: string; kind?: string; area?: string; loc?: number; churn?: number; name?: string; key?: string; title?: string; method?: string; file?: string; line?: number;
}
export interface GraphEdge { from: string; to: string; type: string }
export interface KnowledgeGraph {
  repo: string; commit: string | null; builtAt: string;
  profile: { language: string; runner?: string };
  nodes: GraphNode[]; edges: GraphEdge[];
  insights: {
    stats: Record<string, number | undefined>;
    hubs: { file: string }[]; hotspots: { file: string }[]; untested: { file: string }[]; cycles: string[][];
  };
}
export interface GraphResponse { built: boolean; builtAt: string | null; commit: string | null; head: string | null; graph: KnowledgeGraph | null }

/** Everything delivered or in progress (console/api/src/portfolio.ts) */
export interface Portfolio {
  projects: {
    name: string; origin: 'greenfield' | 'brownfield'; finished: boolean; stage: string; updatedAt: string | null;
    changesDelivered: number; changesOpen: number;
    graph: { sourceFiles: number; testFiles: number; testedSourceFiles: number; routes: number; requirements: number } | null;
  }[];
  taskSets: {
    name: string; repo: string; tasks: number; valid: number; types: Record<string, number>;
    solvers: { model: string; attempted: number; resolved: number; costUsd: number }[]; hasReport: boolean; updatedAt: string | null;
  }[];
  deliveries: { at: string; kind: 'build' | 'change' | 'tasks'; project: string; title: string; detail: string; link: string }[];
}

/** A move the factory leaves to a human (docs/decisions/0004-human-moves-in-the-console.md) */
export interface HumanMove { id: 'authorize' | 'unpark' | 'pull'; label: string; from: string; to: string; types: string[] }
export interface Story {
  key: string; type: string; attention: boolean; summary: string; status: string; priority: string | null; flag: string | null; body: string | null;
  /** labelled factory-manual: the human owns every move of it */
  manual: boolean;
  /** the move waiting for a human, or null */
  move: HumanMove['id'] | 'manual' | null;
  /** sent back for rework at least once, however briefly (docs/decisions/0007) */
  cameBack: boolean;
}
/** An item's status timeline and its rework rounds, from Jira's history */
export interface ItemHistory {
  key: string;
  statuses: { at: string; from: string; to: string }[];
  rejections: { at: string; from: string; by: string | null; reason: string | null }[];
}

/** Only `waiting` and `needs_input` need the human (docs/decisions/0008-run-status-needs-you.md). */
export type RunStatus = 'running' | 'waiting' | 'working' | 'idle' | 'needs_input' | 'interrupted' | 'stopped' | 'error';
export interface RunEvent { seq: number; at: string; kind: 'you' | 'factory' | 'agent' | 'tool' | 'notice' | 'error'; text: string; sub?: boolean }
export interface Pending {
  id: string;
  kind: 'permission' | 'question';
  tool: string;
  summary: string;
  questions?: { question: string; header?: string; multiSelect?: boolean; options: { label: string; description?: string }[] }[];
}
export interface RunSummary {
  id: string;
  mode: 'new' | 'resume' | 'change' | 'adopt' | 'tasks';
  title: string;
  project: string | null;
  status: RunStatus;
  sessionId: string | null;
  createdAt: string;
  updatedAt: string;
  costUsd: number;
  turns: number;
  agentsSpawned: number;
  lastMessage: string;
  /** background tasks running right now */
  background?: number;
  /** for a waiting run: a story move on the board (no reply needed), or the human's answer */
  waitingFor?: 'move' | 'answer';
  pending: Pending[];
  eventCount: number;
}
export interface Run extends RunSummary { events: RunEvent[] }

export const RUN_STATUS: Record<RunStatus, { label: string; tone: 'good' | 'warning' | 'critical' | 'info' | 'muted'; icon: string }> = {
  running: { label: 'Running', tone: 'info', icon: '▶' },
  waiting: { label: 'Waiting for you', tone: 'warning', icon: '●' },
  working: { label: 'Working in the background', tone: 'info', icon: '◌' },
  idle: { label: 'Paused', tone: 'muted', icon: '○' },
  needs_input: { label: 'Needs your decision', tone: 'warning', icon: '●' },
  interrupted: { label: 'Interrupted', tone: 'muted', icon: '‖' },
  stopped: { label: 'Stopped', tone: 'muted', icon: '■' },
  error: { label: 'Failed', tone: 'critical', icon: '✕' },
};

export type SetupLevel = 'required' | 'recommended' | 'optional';
export interface SetupTest { verdict: 'pass' | 'warn' | 'fail'; output: string; at: string; exitCode: number | null }
export interface SetupField { key: string; label: string; required: boolean; secret?: boolean; hint?: string; placeholder?: string; set: boolean; value: string | null; display: string | null }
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
/** What the Install button would run, and the last install of this item since the server started. */
export interface ServiceInfo extends Installable {
  id: string; name: string; level: SetupLevel; purpose: string; docs: string; url: string | null;
  state: 'up' | 'down' | 'unknown'; detail: string; howToStart: string | null;
  /** false when what it needs is down (Start would only hang); howToStart says what to do */
  startable: boolean;
}
export interface ServicesReport { checkedAt: string | null; checking: boolean; services: ServiceInfo[] }
export type UpdateStatus = 'available' | 'current' | 'unmanaged' | 'unknown';
export interface UpdateState { status: UpdateStatus; installed: string | null; latest: string | null }
export interface UpdateReport { checkedAt: string | null; checking: boolean; items: Record<string, UpdateState> }
export interface Installable { installable: boolean; installSteps: string[]; updatable: boolean; updateSteps: string[]; installNote: string | null; installVerb: 'Install' | 'Start'; installJob: InstallJob | null }
export interface SetupInfo {
  checkedAt: string;
  prereqs: ({ id: string; name: string; level: SetupLevel; neededFor: string; install: string; found: boolean; version: string | null } & Installable)[];
  integrations: { id: string; name: string; level: SetupLevel; purpose: string; skip: string | null; docs: string; file: string; fileExists: boolean; state: 'ok' | 'partial' | 'missing' | 'inherited' | 'defaults'; missing: string[]; fields: SetupField[]; testable: boolean; testNote: string | null; lastTest: SetupTest | null }[];
  tools: ({ id: string; name: string; level: SetupLevel; purpose: string; install: string; docs: string; kind: 'tool' | 'server'; url: string | null; present: boolean | null; testable: boolean; testNote: string | null; lastTest: SetupTest | null } & Installable)[];
}
/** Items that need attention: required tools not found, recommended integrations not configured. */
export const setupAttention = (s: SetupInfo) =>
  s.prereqs.filter((p) => p.level === 'required' && !p.found).length +
  s.integrations.filter((i) => i.level !== 'optional' && (i.state === 'missing' || i.state === 'partial')).length;

async function http<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { ...(init?.body ? { 'Content-Type': 'application/json' } : {}), 'X-Factory-Console': '1' },
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      message = (await res.json()).error ?? message;
    } catch {
      /* non-JSON error body */
    }
    throw new Error(message);
  }
  return (res.headers.get('content-type') ?? '').includes('json') ? res.json() : (res.text() as Promise<T>);
}
const post = <T>(path: string, body: unknown = {}) => http<T>(path, { method: 'POST', body: JSON.stringify(body) });

@Injectable({ providedIn: 'root' })
export class Store {
  readonly projects = signal<ProjectSummary[]>([]);
  readonly runs = signal<RunSummary[]>([]);
  readonly loaded = signal(false);
  readonly connected = signal(false);
  readonly loadError = signal<string | null>(null);
  /** bumps whenever any project's state file changes on disk */
  readonly projectsVersion = signal(0);
  readonly runEvents = new Subject<{ runId: string; event: RunEvent }>();

  /** runs where the factory has stopped and is waiting on a human */
  readonly needsYou = computed(() => {
    const finished = new Set(this.projects().filter((p) => p.finished).map((p) => p.name));
    return this.runs().filter(
      (r) => r.status === 'needs_input' || (r.status === 'waiting' && !(r.project && finished.has(r.project))),
    );
  });

  constructor() {
    void this.refresh();
    this.listen();
  }

  async refresh() {
    try {
      const [projects, runs] = await Promise.all([http<ProjectSummary[]>('/api/projects'), http<RunSummary[]>('/api/runs')]);
      this.projects.set(projects);
      this.runs.set(runs);
      this.loadError.set(null);
    } catch (e) {
      this.loadError.set((e as Error).message);
    } finally {
      this.loaded.set(true);
    }
  }

  private listen() {
    const es = new EventSource('/api/events');
    es.onopen = () => {
      // Anything could have changed while the stream was down.
      if (this.loaded()) void this.refresh();
      this.connected.set(true);
    };
    es.onerror = () => this.connected.set(false);
    es.addEventListener('projects', async () => {
      this.projects.set(await http<ProjectSummary[]>('/api/projects'));
      this.projectsVersion.update((v) => v + 1);
    });
    es.addEventListener('run', (m) => {
      const run = JSON.parse((m as MessageEvent).data) as RunSummary;
      this.runs.update((all) => [run, ...all.filter((r) => r.id !== run.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    });
    es.addEventListener('run-event', (m) => this.runEvents.next(JSON.parse((m as MessageEvent).data)));
  }

  project = (name: string) => http<ProjectDetail>(`/api/projects/${encodeURIComponent(name)}`);
  board = (name: string, refresh = false) => http<Board>(`/api/projects/${encodeURIComponent(name)}/board${refresh ? '?refresh=1' : ''}`);
  doc = (name: string, path: string) => http<string>(`/api/projects/${encodeURIComponent(name)}/doc?path=${encodeURIComponent(path)}`);
  stories = (name: string, refresh = false) =>
    http<{ moves: HumanMove[]; stories: Story[] }>(`/api/projects/${encodeURIComponent(name)}/stories${refresh ? '?refresh=1' : ''}`);
  kanban = (name: string, refresh = false) => http<Kanban>(`/api/projects/${encodeURIComponent(name)}/kanban${refresh ? '?refresh=1' : ''}`);
  graph = (name: string) => http<GraphResponse>(`/api/projects/${encodeURIComponent(name)}/graph`);
  buildGraph = (name: string) => post<GraphResponse>(`/api/projects/${encodeURIComponent(name)}/graph/build`);
  portfolio = () => http<Portfolio>('/api/portfolio');
  readonly setupAttention = signal(0);
  /**
   * Why the Console server needs a restart, or null. API code changed after it started, or it is
   * older than /api/server itself: either way the page may call routes it does not have.
   */
  readonly serverStale = signal<string | null>(null);
  checkServer = async () => {
    try {
      const s = await http<{ startedAt: string; stale: boolean; changed: string[] }>('/api/server');
      this.serverStale.set(s.stale ? `its code changed after it started (${s.changed.slice(0, 3).join(', ')}${s.changed.length > 3 ? ', …' : ''})` : null);
    } catch (e) {
      // 404: a server from before this check existed. Anything else (server down) is not this banner's business.
      if (e instanceof Error && e.message === 'Not found') this.serverStale.set('it is running code older than this page');
    }
  };
  setup = async () => {
    const s = await http<SetupInfo>('/api/setup');
    this.setupAttention.set(setupAttention(s));
    return s;
  };
  saveSetup = (id: string, values: Record<string, string | null>) => post<{ ok: true }>(`/api/setup/${encodeURIComponent(id)}`, { values });
  testSetup = (id: string) => post<SetupTest>(`/api/setup/${encodeURIComponent(id)}/test`);
  installSetup = (id: string, mode: 'install' | 'update' = 'install') => post<InstallJob>(`/api/setup/${encodeURIComponent(id)}/install`, { mode });
  setupServices = (refresh = false) => http<ServicesReport>(`/api/setup/services${refresh ? '?refresh=1' : ''}`);
  setupUpdates = (refresh = false) => http<UpdateReport>(`/api/setup/updates${refresh ? '?refresh=1' : ''}`);
  installStatus = (id: string) => http<InstallJob | null>(`/api/setup/${encodeURIComponent(id)}/install`);
  taskReport = (name: string) => http<string>(`/api/tasksets/${encodeURIComponent(name)}/report`);
  changes = (name: string) => http<ChangeList>(`/api/projects/${encodeURIComponent(name)}/changes`);
  moveChange = (name: string, move: ChangeMoveId, id?: string) =>
    post<{ ok: boolean; message: string }>(`/api/projects/${encodeURIComponent(name)}/changes/move`, id ? { move, id } : { move });
  move = (name: string, keys: string[], to?: string) =>
    post<{ results: { key: string; ok: boolean; message: string }[] }>(`/api/projects/${encodeURIComponent(name)}/moves`, to ? { keys, to } : { keys });
  transitions = (name: string, key: string) =>
    http<{ key: string; status: string; transitions: { name: string; to: string }[] }>(
      `/api/projects/${encodeURIComponent(name)}/items/${encodeURIComponent(key)}/transitions`,
    );
  history = (name: string, key: string) =>
    http<ItemHistory>(`/api/projects/${encodeURIComponent(name)}/items/${encodeURIComponent(key)}/history`);
  environments = (name: string) => http<EnvAccessState>(`/api/projects/${encodeURIComponent(name)}/environments`);
  openEnv = (name: string, env: string) =>
    post<{ url: string; reused: boolean }>(`/api/projects/${encodeURIComponent(name)}/environments/${encodeURIComponent(env)}/open`);
  closeEnvs = (name: string) => post<EnvAccessState>(`/api/projects/${encodeURIComponent(name)}/environments/close`);
  setUpFixedLinks = (name: string) => post<EnvAccessState>(`/api/projects/${encodeURIComponent(name)}/environments/fixed`);
  prototype = (name: string) => http<string>(`/api/projects/${encodeURIComponent(name)}/prototype`);
  run = (id: string) => http<Run>(`/api/runs/${id}`);
  startRun = (body: { mode: string; text?: string; project?: string; source?: string }) => post<RunSummary>('/api/runs', body);
  reply = (id: string, text: string) => post<RunSummary>(`/api/runs/${id}/reply`, { text });
  resolve = (id: string, pendingId: string, body: { decision?: string; answers?: Record<string, string>; message?: string }) =>
    post<RunSummary>(`/api/runs/${id}/pending/${pendingId}`, body);
  stop = (id: string) => post<RunSummary>(`/api/runs/${id}/stop`);
}

export function timeAgo(iso: string | null): string {
  if (!iso) return 'unknown';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  return d < 60 ? `${d} day${d === 1 ? '' : 's'} ago` : new Date(iso).toLocaleDateString();
}

export type Tone = 'good' | 'warning' | 'critical' | 'info' | 'muted';
export interface Health { label: string; tone: Tone; icon: string; next: string; run?: RunSummary }

/** One-line answer to "how is this project doing and what happens next", from state plus console runs. */
export function projectHealth(p: ProjectSummary, runs: RunSummary[]): Health {
  const mine = runs.filter((r) => r.project === p.name);
  const waiting = mine.find((r) => r.status === 'needs_input' || r.status === 'waiting');
  const running = mine.find((r) => r.status === 'running' || r.status === 'working');
  if (p.finished)
    return p.origin === 'brownfield'
      ? { label: 'Delivered', tone: 'good', icon: '✓', next: 'Every change request is delivered. Send the next one, or generate tasks.' }
      : { label: 'Delivered', tone: 'good', icon: '✓', next: 'Live in production. Add scope with a change request.' };
  if (waiting) return { label: 'Needs your decision', tone: 'warning', icon: '●', next: 'The factory has stopped and is waiting for your answer.', run: waiting };
  const stage = p.stages.find((s) => s.state === 'current')?.id;
  const bugs = p.openBugs.length;
  const next =
    stage === 'review'
      ? 'Review the planning package, then move the stories you authorize to In Development, here under Your moves or on the Jira board.'
      : bugs
        ? `${bugs} open bug${bugs === 1 ? '' : 's'} must be fixed before any new work starts.`
        : `Next up: ${p.currentStage}.`;
  if (running) return { label: 'Building', tone: 'info', icon: '▶', next, run: running };
  if (bugs) return { label: 'Blocked by bugs', tone: 'critical', icon: '!', next };
  return { label: 'Paused', tone: 'muted', icon: '‖', next: `${next} No run is active; resume the build to continue.` };
}

/** The orchestrator writes its status as "…history… NOW: … NEXT: …". Split that for display. */
export function splitStatus(note: string): { now: string; next: string; history: string } {
  const now = note.match(/\bNOW:\s*([\s\S]*?)(?=\s*\bNEXT:|$)/);
  const next = note.match(/\bNEXT:\s*([\s\S]*)$/);
  const cut = Math.min(...[now?.index, next?.index].filter((i): i is number => i !== undefined), note.length);
  return { now: now?.[1].trim() ?? '', next: next?.[1].trim() ?? '', history: note.slice(0, cut).trim() };
}
