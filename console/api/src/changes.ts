import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { FACTORY_ROOT } from './paths.js';
import { HttpError, projectDir } from './projects.js';
import { noteOnRun, wakeForMoves, watchedRuns } from './runs.js';

const run = promisify(execFile);

/**
 * The human moves of an ADOPTED (brownfield) project that runs without Jira
 * (brownfield/change.mjs). They are the same decisions the board's Your moves
 * makes for a Jira project: approve the reconstructed baseline (Checkpoint B),
 * authorize a planned change, allow one more rework round after the reviewer
 * parked it, and resume the delivery of an approved change that was parked.
 * Each move only records the decision; `change.mjs build` does the work.
 */
export const CHANGE_MOVES = [
  { id: 'approve-baseline', label: 'Approve the baseline' },
  { id: 'authorize', label: 'Authorize for build' },
  { id: 'rework', label: 'Allow one more rework round' },
  { id: 'deliver', label: 'Resume delivery' },
] as const;
export type ChangeMoveId = (typeof CHANGE_MOVES)[number]['id'];

export interface ChangeItem {
  id: string;
  request: string;
  status: string;
  parkedReason: string | null;
  move: ChangeMoveId | null;
  reworkRounds: number;
  docs: string[];
}

async function readState(name: string) {
  const dir = projectDir(name);
  const state = JSON.parse((await readFile(join(dir, '.factory', 'state.json'), 'utf8')).replace(/^﻿/, ''));
  return { dir, state };
}

/** The move a change is waiting for, decided from its recorded state (the same rules change.mjs checks). */
function moveFor(c: Record<string, any>): ChangeMoveId | null {
  if (c.status === 'human-review') return 'authorize';
  if (c.status === 'parked' && !c.merged && /reviewer/.test(c.parkedReason ?? '')) return 'rework';
  if (c.status === 'parked' && c.merged && c.gates?.review === 'APPROVED') return 'deliver';
  return null;
}

export async function listChanges(name: string) {
  const { dir, state } = await readState(name);
  const brownfield = state.origin?.type === 'brownfield';
  if (!brownfield) return { brownfield: false, baselineApproved: false, baselineMove: null, changes: [] as ChangeItem[] };
  const baselineApproved = !!state.approvals?.baseline;
  const changes: ChangeItem[] = (Array.isArray(state.changes) ? state.changes : []).map((c: Record<string, any>) => {
    const cdir = join('.factory', 'changes', String(c.id));
    // What a human reads before the move: the stories, the delta spec and the latest review.
    const reviews = existsSync(join(dir, cdir))
      ? readdirSync(join(dir, cdir)).filter((f) => /^review-\d+\.md$/.test(f)).sort((a, b) => parseInt(a.slice(7)) - parseInt(b.slice(7)))
      : [];
    return {
      id: String(c.id),
      request: String(c.request ?? ''),
      status: String(c.status ?? ''),
      parkedReason: c.parkedReason ?? null,
      move: moveFor(c),
      reworkRounds: Array.isArray(c.extraRework) ? c.extraRework.length : 0,
      docs: ['stories.md', 'spec-delta.md', ...reviews.slice(-1)].map((f) => join(cdir, f).replaceAll('\\', '/')).filter((f) => existsSync(join(dir, f))),
    };
  });
  return { brownfield, baselineApproved, baselineMove: baselineApproved ? null : ('approve-baseline' as const), changes };
}

/**
 * Make one human move. The move is re-decided here from a fresh read of the state file, then
 * change.mjs records it with FACTORY_HUMAN_MOVE=console (the only way change.mjs accepts a move
 * without a person at a terminal). A run waiting for the move is told, as with board moves.
 */
export async function moveChange(name: string, move: string, id?: string) {
  const known = CHANGE_MOVES.find((m) => m.id === move);
  if (!known) throw new HttpError(400, `Unknown move "${move}"`);
  const { state } = await readState(name);
  if (state.origin?.type !== 'brownfield') throw new HttpError(409, `${name} is not an adopted project`);
  let what: string;
  if (move === 'approve-baseline') {
    if (state.approvals?.baseline) throw new HttpError(409, 'The baseline is already approved.');
    what = 'approved the reconstructed baseline (Checkpoint B)';
  } else {
    const c = (state.changes ?? []).find((x: Record<string, any>) => String(x.id) === id);
    if (!c) throw new HttpError(404, `No change ${id}`);
    if (moveFor(c) !== move) throw new HttpError(409, `Change ${id} is ${c.status}: "${known.label}" is not the move it is waiting for.`);
    what = move === 'authorize' ? `authorized change ${id} for build` : move === 'rework' ? `allowed one more rework round for change ${id}` : `resumed delivery of change ${id}`;
  }
  const args = [join(FACTORY_ROOT, 'brownfield', 'change.mjs'), move, name, ...(move === 'approve-baseline' ? [] : [id!])];
  try {
    await run(process.execPath, args, {
      cwd: FACTORY_ROOT,
      env: { ...process.env, FACTORY_HUMAN_MOVE: 'console', FACTORY_HUMAN: process.env.FACTORY_HUMAN ?? 'a human' },
      timeout: 60_000,
    });
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    throw new HttpError(409, (err.stderr || err.message).trim().split('\n').at(-1) ?? 'The move failed.');
  }
  const next = move === 'approve-baseline'
    ? 'Continue with the change request, if one was given.'
    : `Run node brownfield/change.mjs build ${name} ${id} to carry on.`;
  const message = `The human ${what} in the console's Your moves. ${next}`;
  for (const r of watchedRuns().filter((x) => x.project === name)) {
    if (!wakeForMoves(r.id, message)) noteOnRun(r.id, `Your move: ${what}. Not sent to the factory, because it is not waiting for a move.`);
  }
  return { ok: true, message: `You ${what}.` };
}
