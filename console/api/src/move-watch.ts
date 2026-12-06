import { jira } from './board.js';
import { getProject } from './projects.js';
import { markMovesChecked, noteOnRun, wakeForMoves, watchedRuns, type Run } from './runs.js';
import { MOVES } from './stories.js';

/**
 * Story moves happen on the board (Work items or Jira), never in a run. While a run is stopped
 * between turns, this watches its project's board for moves the human made and tells the run
 * (docs/decisions/0009-moves-outside-the-run.md). The watching is PowerShell against Jira and costs
 * no Claude tokens; only a wake does, and three guards keep wakes to one per batch of moves.
 */
export const POLL_MS = 60_000;
/** Guard 1: wait until the board has been quiet this long after the last human move. */
export const SETTLE_MS = 3 * 60_000;

const MANUAL_LABEL = 'factory-manual';

export interface BoardMove {
  key: string;
  from: string;
  to: string;
  /** when Jira recorded it */
  at: string;
  via: 'Work items' | 'Jira board';
}

const ms = (t: string) => Date.parse(t.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));

/**
 * The human moves in one item's history after `since`: the moves decision 0004 leaves to a human,
 * or any move of a manual item. A move made with a factory agent's attribution comment is the
 * factory's own and never counts.
 */
export function humanMovesIn(
  item: { key: string; type: string; labels: string[] },
  statuses: { at: string; from: string; to: string }[],
  comments: { at: string; text: string }[],
  since: string,
): BoardMove[] {
  const after = Date.parse(since);
  const manual = item.labels.includes(MANUAL_LABEL);
  const near = (at: string) => comments.filter((c) => ms(c.at) >= ms(at) && ms(c.at) - ms(at) <= 60_000);
  return statuses
    .filter((s) => ms(s.at) > after)
    .filter((s) => manual || MOVES.some((m) => m.from === s.from && m.to === s.to && (m.types as readonly string[]).includes(item.type)))
    .filter((s) => !near(s.at).some((c) => c.text.startsWith(`Status -> ${s.to} - by factory agent:`)))
    .map((s) => ({
      key: item.key, from: s.from, to: s.to, at: s.at,
      via: near(s.at).some((c) => /^Moved by a human in the (Forgeline|Factory) Console/.test(c.text)) ? ('Work items' as const) : ('Jira board' as const),
    }));
}

/**
 * What to do with the human moves found for a stopped run. Guard 1: nothing until the board has
 * been quiet for SETTLE_MS. Guard 2: wake only a run waiting for a move; otherwise only note the
 * moves in the run window. Guard 3: at most one wake per stop.
 */
export function decide(
  run: Pick<Run, 'status' | 'waitingFor' | 'stoppedAt' | 'wokenAt'>,
  moves: BoardMove[],
  now: number,
): 'none' | 'settle' | 'wake' | 'note' {
  if (!moves.length) return 'none';
  const latest = Math.max(...moves.map((m) => ms(m.at)));
  if (now - latest < SETTLE_MS) return 'settle';
  const wokenThisStop = !!run.wokenAt && !!run.stoppedAt && run.wokenAt >= run.stoppedAt;
  // Moves made while the factory was mid-turn are only noted: it may have read them itself, and
  // they are not the move it stopped for. Only a move made after it stopped can wake it.
  const sinceStop = !!run.stoppedAt && moves.some((m) => ms(m.at) > Date.parse(run.stoppedAt!));
  return run.status === 'waiting' && run.waitingFor === 'move' && !wokenThisStop && sinceStop ? 'wake' : 'note';
}

const clock = (at: string) => {
  const d = new Date(ms(at));
  return isNaN(d.getTime()) ? at : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
};

/** "CHUB-11 Parked → In Development (Jira board, 08:30)"; long batches are summarised to keep the message short. */
export function describeMoves(moves: BoardMove[]): string {
  const sorted = [...moves].sort((a, b) => ms(a.at) - ms(b.at));
  const line = (m: BoardMove) => `${m.key} ${m.from} → ${m.to} (${m.via}, ${clock(m.at)})`;
  if (sorted.length <= 8) return sorted.map(line).join('; ');
  const rest = sorted.slice(6);
  return `${sorted.slice(0, 6).map(line).join('; ')}; and ${rest.length} more: ${rest.map((m) => m.key).join(', ')}`;
}

// ---- the watcher ----------------------------------------------------------

export interface WatchDeps {
  jira: (args: string[]) => Promise<string>;
  now: () => number;
  wake: (runId: string, message: string) => boolean;
  note: (runId: string, text: string) => void;
  markChecked: (runId: string, until: string) => void;
  projectKey: (name: string) => Promise<string | null>;
}

const realDeps: WatchDeps = {
  jira,
  now: () => Date.now(),
  wake: wakeForMoves,
  note: noteOnRun,
  markChecked: markMovesChecked,
  projectKey: async (name) => (await getProject(name)).key,
};

/** Per run: each item's status when last examined, so unchanged items are not re-read every minute. */
const examined = new Map<string, Map<string, string>>();

function parseHistory(out: string) {
  const statuses: { at: string; from: string; to: string }[] = [];
  const comments: { at: string; text: string }[] = [];
  for (const line of out.split(/\r?\n/)) {
    const [kind, at, ...rest] = line.split('|');
    if (kind === 'STATUS' && rest.length >= 2) statuses.push({ at, from: rest[0], to: rest[1] });
    else if (kind === 'COMMENT' && at) comments.push({ at, text: rest.join('|') });
  }
  return { statuses, comments };
}

/** Look at one stopped run's board once. Returns what was decided, for tests and logs. */
export async function checkRun(run: Run, deps: WatchDeps = realDeps) {
  const since = run.movesCheckedUntil ?? run.stoppedAt ?? run.updatedAt;
  const key = run.project ? await deps.projectKey(run.project) : null;
  if (!key || !since) return { action: 'none' as const, moves: [] as BoardMove[] };

  // Every item whose status changed since then, by a relative time so Jira's time zone does not matter.
  const minutes = Math.max(1, Math.ceil((deps.now() - Date.parse(since)) / 60_000) + 1);
  const out = await deps.jira(['search', `project = ${key} AND status CHANGED AFTER "-${minutes}m" ORDER BY key ASC`, '500']);
  const seen = examined.get(run.id) ?? new Map<string, string>();
  examined.set(run.id, seen);
  const candidates = out
    .split(/\r?\n/)
    .map((l) => l.split('|'))
    .filter((p) => p.length >= 7 && /^[A-Z][A-Z0-9]+-\d+$/.test(p[0]) && !/^sub-?task$/i.test(p[1]) && p[1] !== 'Epic')
    .map((p) => ({ key: p[0], type: p[1], status: p[2], labels: p[5] ? p[5].split(',').filter(Boolean) : [] }))
    .filter((c) => seen.get(c.key) !== c.status);

  const moves: BoardMove[] = [];
  for (let i = 0; i < candidates.length; i += 4) {
    await Promise.all(
      candidates.slice(i, i + 4).map(async (c) => {
        const h = parseHistory(await deps.jira(['history', c.key]));
        moves.push(...humanMovesIn(c, h.statuses, h.comments, since));
      }),
    );
  }
  const action = decide(run, moves, deps.now());
  // Only remember an item's status once its moves are settled and reported, so a settle-wait re-reads it.
  if (action !== 'settle') for (const c of candidates) seen.set(c.key, c.status);
  if (action === 'wake' || action === 'note') {
    const text = describeMoves(moves);
    const latest = moves.map((m) => new Date(ms(m.at)).toISOString()).sort().at(-1)!;
    const woke = action === 'wake' && deps.wake(run.id, `The human moved on the board: ${text}. Re-read the board and continue.`);
    const why =
      action === 'wake'
        ? 'its session could not be reopened right now; send a message to continue'
        : run.status === 'idle'
          ? 'it is paused'
          : run.waitingFor !== 'move'
            ? 'it is waiting for your answer, not a move'
            : run.wokenAt && run.stoppedAt && run.wokenAt >= run.stoppedAt
              ? 'it has already been told once since it stopped'
              : 'these moves were made while it was working';
    deps.note(run.id, woke ? `Board moves: ${text}. The factory has been told and is continuing.` : `Board moves: ${text}. Not sent to the factory: ${why}.`);
    deps.markChecked(run.id, latest);
    return { action: woke ? ('wake' as const) : ('note' as const), moves };
  }
  return { action, moves };
}

let timer: NodeJS.Timeout | null = null;
let busy = false;

/** Start watching. One search per stopped run per minute; nothing at all while no run is stopped. */
export function startMoveWatch() {
  if (timer) return;
  timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      for (const run of watchedRuns()) {
        await checkRun(run).catch((e) => console.error(`move watch, run ${run.id}:`, (e as Error).message));
      }
    } finally {
      busy = false;
    }
  }, POLL_MS);
  timer.unref();
}
