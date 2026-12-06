import { query, type CanUseTool, type PermissionResult, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_DIR, FACTORY_ROOT, MAX_ACTIVE_RUNS, PROJECT_NAME_RE, RUN_COMMAND } from './paths.js';
import { HttpError, listProjectNames } from './projects.js';

export type RunMode = 'new' | 'resume' | 'change' | 'adopt' | 'tasks';
/**
 * Between turns a run is `waiting` (the factory asked the human), `working` (it ended its turn while
 * background work runs, and will continue by itself) or `idle` (it asked nothing and nothing runs).
 * Only `waiting` and `needs_input` need the human (docs/decisions/0008-run-status-needs-you.md).
 */
export type RunStatus = 'running' | 'waiting' | 'working' | 'idle' | 'needs_input' | 'interrupted' | 'stopped' | 'error';

export interface RunEvent {
  seq: number;
  at: string;
  kind: 'you' | 'factory' | 'agent' | 'tool' | 'notice' | 'error';
  text: string;
  /** true when the event came from inside a subagent rather than the orchestrator */
  sub?: boolean;
}

export interface Pending {
  id: string;
  kind: 'permission' | 'question';
  tool: string;
  summary: string;
  questions?: { question: string; header?: string; multiSelect?: boolean; options: { label: string; description?: string }[] }[];
}

export interface Run {
  id: string;
  mode: RunMode;
  title: string;
  project: string | null;
  status: RunStatus;
  sessionId: string | null;
  createdAt: string;
  updatedAt: string;
  costUsd: number;
  turns: number;
  agentsSpawned: number;
  /** last thing the factory said - what the human is being asked when status is "waiting" */
  lastMessage: string;
  /** background tasks (subagents, shell commands) running right now */
  background?: number;
  /** when the last turn ended */
  stoppedAt?: string;
  /** for a waiting run: a story move on the board, or the human's reply */
  waitingFor?: 'move' | 'answer';
  /** when the console last woke this run for board moves (decision 0009); at most once per stop */
  wokenAt?: string;
  /** human moves up to this time have been reported to the run */
  movesCheckedUntil?: string;
  pending: Pending[];
  events: RunEvent[];
}

interface Live {
  q: Query;
  inbox: Inbox;
  abort: AbortController;
  resolvers: Map<string, (r: PermissionResult) => void>;
  inputs: Map<string, Record<string, unknown>>;
  alwaysAllow: Set<string>;
  knownProjects: Set<string>;
  /** live background task ids, replaced on every background_tasks_changed (the SDK's level signal) */
  background: Set<string>;
  /** the orchestrator's last message this turn, marker included: decides the status at turn end */
  lastRaw: string;
  /** a result arrived and no new turn has started since */
  betweenTurns: boolean;
}

/**
 * The factory ends a message with this line when it stops to wait for the human. The console hides
 * it. The gates the console already recognises count too, so a forgotten marker never hides an
 * approval (docs/decisions/0008-run-status-needs-you.md).
 */
export const WAITING_MARKER = '[[waiting for you]]';
/** Used instead when what the factory waits for is a story move on the board (decision 0009). */
export const MOVE_MARKER = '[[waiting for a move]]';
const MARKER_RE = /[ \t]*\[\[waiting for (you|a move)\]\][ \t]*/gi;
const GATE_RE = /Checkpoint #[1-5]\b|Human Review gate|Retrospective approval/i;
export const stripMarker = (text: string) => text.replace(MARKER_RE, '').trimEnd();
const hasMarker = (text: string) => {
  const t = text.toLowerCase();
  return t.includes(WAITING_MARKER) || t.includes(MOVE_MARKER);
};
export const asksForHuman = (text: string) => hasMarker(text) || GATE_RE.test(text);
/**
 * What a waiting run waits for. A move is answered on the board (Work items or Jira) and the console
 * wakes the run; anything else (a question, an approval checkpoint) needs the human's reply.
 */
export const waitingFor = (text: string): 'move' | 'answer' =>
  text.toLowerCase().includes(MOVE_MARKER) || (/Human Review gate/i.test(text) && !/Checkpoint #[1-5]\b|Retrospective approval/i.test(text))
    ? 'move'
    : 'answer';
/** The status a run takes when a turn ends. */
export const endOfTurnStatus = (lastRaw: string, background: number, isError: boolean): RunStatus => {
  if (isError) return 'error';
  // While work still runs, only the explicit marker means "stopped for you". A gate merely named
  // ("the spec-writer is still running; Checkpoint #5 gates all code") is not that gate.
  const asks = background > 0 ? hasMarker(lastRaw) : asksForHuman(lastRaw);
  return asks ? 'waiting' : background > 0 ? 'working' : 'idle';
};

const MAX_EVENTS = 1500;
const STORE = join(DATA_DIR, 'runs.json');

export const bus = new EventEmitter();
bus.setMaxListeners(0);

const runs = new Map<string, Run>();
const live = new Map<string, Live>();

/** Streaming input for query(): lets replies be pushed into a session that is still open. */
class Inbox implements AsyncIterable<SDKUserMessage> {
  private queue: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private closed = false;
  push(text: string) {
    this.queue.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null });
    this.wake?.();
  }
  close() {
    this.closed = true;
    this.wake?.();
  }
  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    while (true) {
      while (this.queue.length) yield this.queue.shift()!;
      if (this.closed) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

// ---- persistence ---------------------------------------------------------

let saveTimer: NodeJS.Timeout | null = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    try {
      const tmp = STORE + '.tmp';
      await writeFile(tmp, JSON.stringify([...runs.values()]));
      await rename(tmp, STORE);
    } catch (e) {
      console.error('could not persist runs:', e);
    }
  }, 500);
}

export function loadRuns() {
  mkdirSync(DATA_DIR, { recursive: true });
  if (!existsSync(STORE)) return;
  try {
    for (const r of JSON.parse(readFileSync(STORE, 'utf8')) as Run[]) {
      // Nothing survives a server restart in-process; the Claude session on disk does.
      if (r.status === 'running' || r.status === 'needs_input' || r.status === 'working') r.status = 'interrupted';
      r.background = 0;
      r.pending = [];
      runs.set(r.id, r);
    }
  } catch (e) {
    console.error('could not read saved runs:', e);
  }
}

// ---- helpers -------------------------------------------------------------

const summaryOf = (r: Run) => ({ ...r, events: undefined, eventCount: r.events.length });
export type RunSummary = ReturnType<typeof summaryOf>;

function touch(run: Run) {
  run.updatedAt = new Date().toISOString();
  bus.emit('run', summaryOf(run));
  save();
}

function addEvent(run: Run, kind: RunEvent['kind'], text: string, sub = false) {
  const ev: RunEvent = { seq: (run.events.at(-1)?.seq ?? 0) + 1, at: new Date().toISOString(), kind, text, ...(sub ? { sub } : {}) };
  run.events.push(ev);
  if (run.events.length > MAX_EVENTS) run.events.splice(0, run.events.length - MAX_EVENTS);
  bus.emit('run-event', { runId: run.id, event: ev });
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function describeTool(name: string, input: Record<string, unknown>): string {
  const pick = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '');
  const detail =
    pick('command') || pick('file_path') || pick('pattern') || pick('url') || pick('skill') || pick('description') || JSON.stringify(input);
  return clip(detail.replace(/\s+/g, ' '), 400);
}

function buildPrompt(mode: RunMode, text: string, project: string | null, source: string | null = null): { prompt: string; intent: string } {
  if (mode === 'adopt')
    return {
      prompt: `${RUN_COMMAND} adopt ${source && /\s/.test(source) ? `"${source}"` : source}${text ? ` "${text.replace(/"/g, "'")}"` : ''}`.trim(),
      intent: `a BROWNFIELD ADOPTION of the existing codebase at "${source}" (the skill's BROWNFIELD MODE): import a copy (never push to its origin), run the codebase-analyst, and stop at Checkpoint B for the human to approve the reconstructed baseline${text ? ', then run the given change request through the normal change flow' : ''}. Include the literal text "Checkpoint B" when you stop there.`,
    };
  if (mode === 'tasks')
    return {
      prompt: `${RUN_COMMAND} tasks ${project}${text ? ` ${text}` : ''}`.trim(),
      intent: `TASK MODE on the existing project "${project}": turn it into validated coding tasks (taskmode/: mine, new-feature tasks through the story-writer, developer and reviewer agents, seeded and AI-authored tasks, the validator, solver scoring, the report). Ask the human before spending on model calls for generation or scoring.`,
    };
  if (mode === 'resume')
    return {
      prompt: `${RUN_COMMAND} resume ${project}`.trim(),
      intent: `RESUME the existing project "${project}" from where it stopped. When the skill's existing-state check offers resume / change / new, the human has already chosen "resume" for "${project}" - do not ask again.`,
    };
  if (mode === 'change')
    return {
      prompt: `${RUN_COMMAND} ${text}`.trim(),
      intent: `a CHANGE REQUEST (backlog addition) on the existing project "${project}". When the skill's existing-state check offers resume / change / new, the human has already chosen "change" for "${project}" - do not ask again.`,
    };
  return {
    prompt: `${RUN_COMMAND} ${text}`.trim(),
    intent: `a NEW project. When the skill's existing-state check offers resume / change / new, the human has already chosen "new" - do not ask again.`,
  };
}

function consoleNote(intent: string): string {
  return [
    'You are running headless under the Factory Console web UI. There is no terminal.',
    `This run was started from the console as ${intent}`,
    'The human reads your messages and replies in the console. Wherever the factory skill says to prompt in the terminal or in chat, end your turn with the question stated clearly at the end of your message; the reply arrives as the next user message.',
    'So the console can show interview questions as a form with choices: whenever you relay questions for the human to answer (the requirements interview, or any set of questions), start each one on its own line as "Q1.", "Q2." and so on; put each fixed choice on its own line as "(a) ...", "(b) ..."; and put the default on its own line starting "Default:". The human\'s reply then arrives as lines like "Q1: (c) Both" or "Q2: default", where default means the default you gave.',
    'So the console can show the right document beside your question: whenever you stop at one of the five approval checkpoints, include the literal text "Checkpoint #N" (N = 1 to 5) in that message; at the brownfield baseline approval include "Checkpoint B"; at the Human Review gate include "Human Review gate"; when asking for retrospective approval include "Retrospective approval".',
    `So the console can tell the human when you actually need them: whenever you end your turn because you are waiting for the human (a question, an approval, a decision, a card to move), make the last line of that message exactly ${WAITING_MARKER}. Never add it when you end a turn only to let background work (subagents, builds, deploys) finish, or when you are only reporting progress; the console hides the line.`,
    `Story moves never happen through this conversation. When what you are waiting for is a story move on the board (the Human Review gate, a parked story, awaiting authorization), say which items need which move, that the human makes it in the console's Work items or on the Jira board, and that you will continue as soon as it is made; do not ask the human to reply. End that message with ${MOVE_MARKER} instead of ${WAITING_MARKER}. A reply never moves or authorizes a story.`,
    'Messages that begin with "[Factory Console]" come from the console, not the human. They only report story moves the human made on the board. Re-read the board (jira.ps1 search) and continue from what it shows. Such a message never answers an approval checkpoint or any other question you asked.',
    'That choice of run mode is the only thing decided in advance. Every approval checkpoint, the Human Review gate and all other gates apply unchanged, and no reply is never approval.',
  ].join('\n');
}

const SIGN_IN = 'Claude is not signed in on this machine. Open a terminal once, run "claude" and sign in with /login (or start the console with ANTHROPIC_API_KEY set), then send a message here to continue.';
const API_ERRORS: Record<string, string> = {
  authentication_failed: SIGN_IN,
  billing_error: 'Claude reported a billing problem with this account.',
  rate_limit: 'Claude usage limit reached. Send a message to continue once the limit resets.',
  overloaded: 'Claude is overloaded right now. Send a message to retry.',
};

// ---- the session loop ----------------------------------------------------

function openSession(run: Run, firstMessage: string, intent: string) {
  const inbox = new Inbox();
  const abort = new AbortController();
  const state: Live = {
    q: undefined as unknown as Query,
    inbox,
    abort,
    resolvers: new Map(),
    inputs: new Map(),
    alwaysAllow: new Set(),
    knownProjects: new Set(),
    // a (re)started CLI process reports nothing until its set changes, so start empty
    background: new Set(),
    lastRaw: '',
    betweenTurns: false,
  };
  run.background = 0;

  const canUseTool: CanUseTool = (toolName, input, { signal }) =>
    new Promise<PermissionResult>((resolve) => {
      if (state.alwaysAllow.has(toolName)) return resolve({ behavior: 'allow', updatedInput: input });
      const isQuestion = toolName === 'AskUserQuestion';
      const p: Pending = {
        id: randomUUID(),
        kind: isQuestion ? 'question' : 'permission',
        tool: toolName,
        summary: isQuestion ? 'The factory has a question for you' : describeTool(toolName, input),
        ...(isQuestion ? { questions: (input.questions as Pending['questions']) ?? [] } : {}),
      };
      const finish = (r: PermissionResult) => {
        if (!state.resolvers.delete(p.id)) return;
        state.inputs.delete(p.id);
        run.pending = run.pending.filter((x) => x.id !== p.id);
        if (run.status === 'needs_input' && run.pending.length === 0) run.status = 'running';
        touch(run);
        resolve(r);
      };
      state.resolvers.set(p.id, finish);
      state.inputs.set(p.id, input);
      signal.addEventListener('abort', () => finish({ behavior: 'deny', message: 'Run was stopped.' }));
      run.pending.push(p);
      run.status = 'needs_input';
      touch(run);
    });

  state.q = query({
    prompt: inbox,
    options: {
      cwd: FACTORY_ROOT,
      ...(run.sessionId ? { resume: run.sessionId } : {}),
      systemPrompt: { type: 'preset', preset: 'claude_code', append: consoleNote(intent) },
      // Load the factory's own CLAUDE.md, skill, agents, hooks and permission rules.
      settingSources: ['user', 'project', 'local'],
      permissionMode: 'default',
      canUseTool,
      abortController: abort,
    },
  });
  live.set(run.id, state);
  void listProjectNames().then((names) => names.forEach((n) => state.knownProjects.add(n)));

  inbox.push(firstMessage);
  run.status = 'running';
  touch(run);
  void pump(run, state);
}

async function pump(run: Run, state: Live) {
  try {
    for await (const msg of state.q) {
      if (msg.type === 'system' && msg.subtype === 'init') {
        run.sessionId = msg.session_id;
        touch(run);
      } else if (msg.type === 'system' && msg.subtype === 'background_tasks_changed') {
        // REPLACE semantics; ambient tasks (watchers) are not activity.
        state.background = new Set(msg.tasks.filter((t) => !t.ambient).map((t) => t.task_id));
        run.background = state.background.size;
        if (run.status === 'working' && state.background.size === 0) run.status = 'idle';
        touch(run);
      } else if (msg.type === 'assistant') {
        const sub = msg.parent_tool_use_id !== null;
        // A turn the factory started by itself (a background task finished): it is running again.
        if (!sub && state.betweenTurns) {
          state.betweenTurns = false;
          state.lastRaw = '';
          if (run.status === 'waiting' || run.status === 'working' || run.status === 'idle') run.status = 'running';
        }
        if (msg.error) addEvent(run, 'error', API_ERRORS[msg.error] ?? `Claude API error: ${msg.error}`);
        for (const block of msg.message.content) {
          if (block.type === 'text' && block.text.trim()) {
            const shown = stripMarker(block.text);
            if (!sub) {
              state.lastRaw = block.text;
              if (shown) run.lastMessage = shown;
            }
            if (shown) addEvent(run, 'factory', shown, sub);
          } else if (block.type === 'tool_use') {
            const input = (block.input ?? {}) as Record<string, unknown>;
            if (block.name === 'Agent' || block.name === 'Task') {
              run.agentsSpawned++;
              addEvent(run, 'agent', `${input.subagent_type ?? 'agent'}: ${clip(String(input.description ?? ''), 200)}`, sub);
            } else {
              addEvent(run, 'tool', `${block.name}  ${describeTool(block.name, input)}`, sub);
            }
          }
        }
        touch(run);
      } else if (msg.type === 'result') {
        run.costUsd = msg.total_cost_usd ?? run.costUsd;
        run.turns += msg.num_turns ?? 0;
        if (msg.subtype !== 'success') addEvent(run, 'error', `Turn ended with ${msg.subtype}`);
        // The turn is over. Waiting for the human only if the factory said so (or stopped at a
        // gate); otherwise working on in the background, or simply paused.
        run.status = endOfTurnStatus(state.lastRaw, state.background.size, !!msg.is_error);
        run.waitingFor = run.status === 'waiting' ? waitingFor(state.lastRaw) : undefined;
        run.stoppedAt = new Date().toISOString();
        state.betweenTurns = true;
        await adoptNewProject(run, state);
        touch(run);
      }
    }
    if (run.status === 'running' || run.status === 'needs_input' || run.status === 'working') run.status = 'stopped';
  } catch (e: any) {
    if (state.abort.signal.aborted) {
      run.status = 'stopped';
      addEvent(run, 'notice', 'Run stopped.');
    } else {
      run.status = 'error';
      addEvent(run, 'error', String(e?.message ?? e));
    }
  } finally {
    live.delete(run.id);
    run.pending = [];
    run.background = 0;
    touch(run);
  }
}

/** For the console's own tests only: drive the real loop with a scripted message stream. */
export const pumpForTests = (run: Run, state: Live) => pump(run, state);
export type { Live as LiveForTests };

/** A new run has no project name until the factory picks one; attach the folder it created. */
async function adoptNewProject(run: Run, state: Live) {
  if (run.project) return;
  const taken = new Set([...runs.values()].map((r) => r.project));
  const fresh = (await listProjectNames()).filter((n) => !state.knownProjects.has(n) && !taken.has(n));
  if (fresh.length === 1) {
    run.project = fresh[0];
    run.title = fresh[0];
  }
}

// ---- public API ----------------------------------------------------------

const activeCount = () => [...runs.values()].filter((r) => live.has(r.id)).length;

export function listRuns(): RunSummary[] {
  return [...runs.values()].map(summaryOf).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getRun(id: string): Run {
  const run = runs.get(id);
  if (!run) throw new HttpError(404, 'Run not found');
  return run;
}

// A local path or a git URL: one line, no quotes or shell metacharacters (it is
// placed into the /factory prompt, and the skill later passes it to git).
// Local paths may contain spaces; URLs may not. Never quotes or shell metacharacters.
const SOURCE_RE = /^(?:(?:[A-Za-z]:[\\/]|[\\/~.])[^"'`$;&|<>\r\n\t]{1,400}|(?:https:\/\/|git@|ssh:\/\/)[^\s"'`$;&|<>]{1,400})$/;

export async function startRun(body: { mode?: string; text?: string; project?: string; source?: string }): Promise<RunSummary> {
  const mode = (['new', 'resume', 'change', 'adopt', 'tasks'] as const).find((m) => m === body.mode) ?? 'new';
  const text = String(body.text ?? '').trim();
  const project = body.project ? String(body.project) : null;
  const source = body.source ? String(body.source).trim() : null;

  // adopt: a change request is optional; tasks: notes are optional.
  const textOptional = mode === 'resume' || mode === 'adopt' || mode === 'tasks';
  if (!textOptional && text.length < 10) throw new HttpError(400, 'Describe the idea in at least a sentence.');
  if (textOptional && text.length > 0 && text.length < 10 && mode === 'adopt') throw new HttpError(400, 'Describe the change in at least a sentence, or leave it empty.');
  if (text.length > 8000) throw new HttpError(400, 'That description is too long (8000 characters max).');
  if (mode === 'adopt' && (!source || !SOURCE_RE.test(source)))
    throw new HttpError(400, 'Give a local path or a git URL (https://, git@ or ssh://) for the codebase to adopt.');
  if (mode !== 'new' && mode !== 'adopt') {
    if (!project || !PROJECT_NAME_RE.test(project) || !(await listProjectNames()).includes(project))
      throw new HttpError(400, 'Choose an existing project.');
    const busy = [...runs.values()].find((r) => r.project === project && live.has(r.id));
    if (busy) throw new HttpError(409, `"${project}" already has an active run.`);
  }
  if (activeCount() >= MAX_ACTIVE_RUNS)
    throw new HttpError(409, `${MAX_ACTIVE_RUNS} runs are already active. Stop one or wait for it to finish.`);

  const now = new Date().toISOString();
  const run: Run = {
    id: randomUUID(),
    mode,
    title: mode === 'adopt' ? `Adopt ${clip(source ?? '', 50)}` : project ?? clip(text, 60),
    project: mode === 'new' || mode === 'adopt' ? null : project,
    status: 'running',
    sessionId: null,
    createdAt: now,
    updatedAt: now,
    costUsd: 0,
    turns: 0,
    agentsSpawned: 0,
    lastMessage: '',
    pending: [],
    events: [],
    // board moves are reported from the start of the run, including those made mid-turn
    movesCheckedUntil: now,
  };
  runs.set(run.id, run);
  const { prompt, intent } = buildPrompt(mode, text, project, source);
  addEvent(run, 'you', mode === 'resume' ? `Resume ${project}` : mode === 'adopt' ? `Adopt ${source}${text ? `: ${text}` : ''}` : mode === 'tasks' ? `Generate tasks for ${project}${text ? `: ${text}` : ''}` : text);
  openSession(run, prompt, intent);
  return summaryOf(run);
}

// ---- board moves (docs/decisions/0009-moves-outside-the-run.md) ------------

/** Runs the board watcher looks at: stopped between turns, with a project. */
export const watchedRuns = () => [...runs.values()].filter((r) => (r.status === 'waiting' || r.status === 'idle') && !!r.project);

/** Record that human moves up to `until` have been reported to this run. */
export function markMovesChecked(id: string, until: string) {
  const run = getRun(id);
  if (!run.movesCheckedUntil || until > run.movesCheckedUntil) run.movesCheckedUntil = until;
  touch(run);
}

/** A line in the run window, from the console. Costs no tokens. */
export function noteOnRun(id: string, text: string) {
  const run = getRun(id);
  addEvent(run, 'notice', text);
  touch(run);
}

/**
 * Wake a run that is waiting for a move, with a message labelled as the console's. Refuses (returns
 * false) unless the run is still waiting for a move, has nothing pending, and has not been woken
 * since it stopped: at most one wake per stop.
 */
export function wakeForMoves(id: string, message: string): boolean {
  const run = getRun(id);
  if (run.status !== 'waiting' || run.waitingFor !== 'move' || run.pending.length) return false;
  if (run.wokenAt && run.stoppedAt && run.wokenAt >= run.stoppedAt) return false;
  const text = `[Factory Console] ${message}`;
  const state = live.get(id);
  if (state) {
    state.inbox.push(text);
  } else {
    // The process that owned this session is gone; reopen it, as a reply would.
    if (!run.sessionId || activeCount() >= MAX_ACTIVE_RUNS) return false;
    openSession(run, text, `a continuation of an earlier ${run.mode} run${run.project ? ` on "${run.project}"` : ''}, woken by the console after board moves.`);
  }
  run.wokenAt = new Date().toISOString();
  run.status = 'running';
  addEvent(run, 'notice', 'Sent to the factory: ' + message);
  touch(run);
  return true;
}

export function reply(id: string, text: string): RunSummary {
  const run = getRun(id);
  text = text.trim();
  if (!text) throw new HttpError(400, 'Reply is empty.');
  if (run.pending.length) throw new HttpError(409, 'Answer the pending request first.');
  addEvent(run, 'you', text);
  const state = live.get(id);
  if (state) {
    state.inbox.push(text);
    run.status = 'running';
    touch(run);
  } else {
    // The process that owned this session is gone; reopen it from the saved session id.
    if (!run.sessionId) throw new HttpError(409, 'This run never started a session and cannot be continued.');
    if (activeCount() >= MAX_ACTIVE_RUNS) throw new HttpError(409, `${MAX_ACTIVE_RUNS} runs are already active.`);
    openSession(run, text, `a continuation of an earlier ${run.mode} run${run.project ? ` on "${run.project}"` : ''}.`);
  }
  return summaryOf(run);
}

export function resolvePending(
  id: string,
  pendingId: string,
  body: { decision?: string; answers?: Record<string, string>; message?: string },
): RunSummary {
  const run = getRun(id);
  const state = live.get(id);
  const p = run.pending.find((x) => x.id === pendingId);
  const finish = state?.resolvers.get(pendingId);
  if (!state || !p || !finish) throw new HttpError(404, 'That request is no longer pending.');
  const input = state.inputs.get(pendingId) ?? {};

  if (p.kind === 'question') {
    const answers = body.answers ?? {};
    addEvent(run, 'you', Object.entries(answers).map(([q, a]) => `${q} → ${a}`).join('\n') || '(no answer)');
    finish({ behavior: 'allow', updatedInput: { ...input, answers } });
  } else if (body.decision === 'allow' || body.decision === 'allow_always') {
    if (body.decision === 'allow_always') state.alwaysAllow.add(p.tool);
    addEvent(run, 'notice', `Allowed ${p.tool}${body.decision === 'allow_always' ? ' for the rest of this run' : ''}: ${clip(p.summary, 160)}`);
    finish({ behavior: 'allow', updatedInput: input });
    if (body.decision === 'allow_always') {
      for (const other of run.pending.filter((x) => x.kind === 'permission' && x.tool === p.tool))
        state.resolvers.get(other.id)?.({ behavior: 'allow', updatedInput: state.inputs.get(other.id) ?? {} });
    }
  } else {
    addEvent(run, 'notice', `Denied ${p.tool}: ${clip(p.summary, 160)}`);
    finish({ behavior: 'deny', message: body.message?.trim() || 'The human denied this action in the Factory Console.' });
  }
  return summaryOf(run);
}

export function stopRun(id: string): RunSummary {
  const run = getRun(id);
  const state = live.get(id);
  if (state) {
    state.abort.abort();
    state.inbox.close();
  } else if (run.status !== 'error') {
    run.status = 'stopped';
    touch(run);
  }
  return summaryOf(run);
}

export function stopAll() {
  for (const s of live.values()) s.abort.abort();
}
