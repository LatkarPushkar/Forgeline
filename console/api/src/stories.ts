import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { clearBoard, getBoard, jira, REJECTED_FROM } from './board.js';
import { DATA_DIR } from './paths.js';
import { getProject, HttpError, projectDir } from './projects.js';

/**
 * Every move on the board that the factory leaves to a human
 * (docs/decisions/0004-human-moves-in-the-console.md). Nothing else can be moved from the
 * console: the server checks each request against this table on a fresh read of the board.
 * Manual items (label `factory-manual`) are handled separately: humans own them end to end.
 */
export const MOVES = [
  { id: 'authorize', label: 'Authorize for build', from: 'Human Review', to: 'In Development', types: ['Story', 'Task'] },
  { id: 'unpark', label: 'Return to build', from: 'Parked', to: 'In Development', types: ['Story', 'Task', 'Bug'] },
  { id: 'pull', label: 'Pull into the next planning pass', from: 'To Do', to: 'Ready for Development', types: ['Story'] },
] as const;
export type MoveId = (typeof MOVES)[number]['id'] | 'manual';

const MANUAL_LABEL = 'factory-manual';

export interface Story {
  key: string;
  /** Story, Bug, Task ... (sub-tasks and epics are left out) */
  type: string;
  summary: string;
  status: string;
  /** an open bug, or anything parked, returned or waiting in Human Review */
  attention: boolean;
  /** P0 / P1 / P2 from the approved stories document, when the story is in it */
  priority: string | null;
  flag: string | null;
  /** the story text and acceptance criteria as approved at Checkpoint 4 */
  body: string | null;
  /** a human-owned item: any transition Jira allows, chosen per item */
  manual: boolean;
  /** the human move this item is waiting for, if any */
  move: MoveId | null;
  /** sent back for rework at least once, however briefly (docs/decisions/0007) */
  cameBack: boolean;
}

type Approved = { priority: string | null; flag: string | null; body: string };

/** The move the factory leaves to a human for this item, if any. */
function moveFor(i: { type: string; status: string; labels: string[] }): MoveId | null {
  if (i.labels.includes(MANUAL_LABEL)) return i.status.toLowerCase() === 'done' ? null : 'manual';
  return MOVES.find((m) => m.from === i.status && (m.types as readonly string[]).includes(i.type))?.id ?? null;
}

/** stories.md sections keyed by "Story N": `### Story 8: Create a new poll  — P0  — Flag: ff_x`. */
async function approvedStories(dir: string): Promise<Map<string, Approved>> {
  const out = new Map<string, Approved>();
  const file = join(dir, '.factory', 'stories.md');
  if (!existsSync(file)) return out;
  const text = (await readFile(file, 'utf8')).replace(/^﻿/, '');
  const heads = [...text.matchAll(/^###\s+(Story\s+\d+)\s*:\s*(.*)$/gm)];
  heads.forEach((h, i) => {
    const rest = text.slice(h.index! + h[0].length, heads[i + 1]?.index ?? text.length);
    out.set(h[1].replace(/\s+/g, ' '), {
      priority: h[2].match(/\bP[0-3]\b/)?.[0] ?? null,
      flag: h[2].match(/Flag:\s*([\w.-]+)/)?.[1] ?? null,
      // a story ends at the next story or the next "## " section (e.g. Epics)
      body: rest.split(/^##\s/m)[0].trim(),
    });
  });
  return out;
}

/** Every item on the board, with each story joined to its approved text for review. */
export async function listStories(name: string, refresh = false) {
  const project = await getProject(name);
  const dir = projectDir(name);
  const board = await getBoard(project.key, refresh);
  let ticketMap: Record<string, string> = {};
  try {
    ticketMap = JSON.parse((await readFile(join(dir, '.jira', 'tickets.json'), 'utf8')).replace(/^﻿/, '')).stories ?? {};
  } catch {
    /* no ticket map yet: stories still list, just without their approved text */
  }
  const labelOf = new Map(Object.entries(ticketMap).map(([label, key]) => [key, label]));
  const approved = await approvedStories(dir);
  const flagged = new Set(board.attention.map((a) => a.key));
  const cameBack = new Set(board.cameBack ?? []);
  const stories = board.issues.map((i): Story => {
    const doc = i.type === 'Story' ? approved.get(labelOf.get(i.key) ?? '') : undefined;
    return {
      key: i.key, type: i.type, summary: i.summary, status: i.status, attention: flagged.has(i.key),
      priority: doc?.priority ?? (i.type === 'Story' ? null : i.priority || null), flag: doc?.flag ?? null, body: doc?.body ?? null,
      manual: i.labels.includes(MANUAL_LABEL), move: moveFor(i), cameBack: cameBack.has(i.key),
    };
  });
  return { moves: MOVES, stories };
}

/** Does a parked-list entry ("CHUB-11" or "CHUB-11 (reason)") name this key? */
export const parkedEntryIs = (entry: string, key: string) => entry.startsWith(key) && !/[A-Za-z0-9-]/.test(entry.charAt(key.length));

export interface Rejection {
  at: string;
  /** the stage it was sent back from */
  from: string;
  /** the rejecting agent, from the factory's attribution comment, when there is one */
  by: string | null;
  /** that agent's own comment made with the move: the reason */
  reason: string | null;
}

/**
 * An item's status timeline and every time it was sent back for rework, read from Jira's history
 * (`jira.ps1 history`). Rework sits in Return to Development for seconds before the coordinator
 * picks it up, so the board never shows it; this does. Read-only.
 */
export async function itemHistory(name: string, key: string) {
  const project = await getProject(name);
  if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key) || !key.startsWith(`${project.key}-`)) throw new HttpError(404, 'Not an item in this project.');
  let out: string;
  try {
    out = await jira(['history', key]);
  } catch (e: any) {
    throw new HttpError(502, `Jira is not reachable: ${String(e.stderr || e.message).trim().split('\n')[0]}`);
  }
  const statuses: { at: string; from: string; to: string }[] = [];
  const comments: { at: string; text: string }[] = [];
  for (const line of out.split(/\r?\n/)) {
    const [kind, at, ...rest] = line.split('|');
    if (kind === 'STATUS' && rest.length >= 2) statuses.push({ at, from: rest[0], to: rest[1] });
    else if (kind === 'COMMENT' && at) comments.push({ at, text: rest.join('|') });
  }
  const ms = (t: string) => Date.parse(t.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  const near = (t: string, s: number) => comments.filter((c) => ms(c.at) >= ms(t) && ms(c.at) - ms(t) <= s * 1000);
  const rejections: Rejection[] = statuses
    .filter((s) => s.to === 'Return to Development' && REJECTED_FROM.includes(s.from))
    .map((s) => {
      const by = near(s.at, 60).map((c) => c.text.match(/^Status -> Return to Development - by factory agent: ([\w-]+)/)?.[1]).find(Boolean) ?? null;
      const own = by ? near(s.at, 120).find((c) => c.text.startsWith(`[factory agent: ${by}]`)) : undefined;
      return { at: s.at, from: s.from, by, reason: own ? own.text.replace(/^\[factory agent: [\w-]+\]\s*/, '') : null };
    });
  return { key, statuses, rejections };
}

/** The transitions Jira allows from a manual item's current status (read-only). */
export async function manualTransitions(name: string, key: string) {
  const project = await getProject(name);
  const { stories } = await listStories(name, true);
  const item = stories.find((s) => s.key === key);
  if (!item || !key.startsWith(`${project.key}-`)) throw new HttpError(404, 'Not an item in this project.');
  if (!item.manual) throw new HttpError(400, `${key} is not a manual item; the factory moves it.`);
  return { key, status: item.status, transitions: (await jiraTransitions(key)).filter((t) => t.to !== item.status) };
}

async function jiraTransitions(key: string): Promise<{ name: string; to: string }[]> {
  const out = await jira(['transitions', key]);
  return out
    .split(/\r?\n/)
    .map((l) => l.split('|'))
    .filter((p) => p.length >= 3 && p[0].trim())
    .map((p) => ({ name: p[1].trim(), to: p.slice(2).join('|').trim() }));
}

type Result = { key: string; ok: boolean; message: string };

/**
 * Make the human moves a person selected in the console. Each item's move is decided here, from
 * its status on a fresh read of the board, never from what the browser sends: an item that is
 * not waiting for a human, or has moved since the page loaded, is refused. `to` is only used for
 * manual items, and must be a transition Jira allows from the item's current status.
 */
export async function moveItems(name: string, keys: unknown, to?: unknown) {
  if (!Array.isArray(keys) || !keys.length || keys.length > 100 || !keys.every((k) => typeof k === 'string'))
    throw new HttpError(400, 'Select at least one item.');
  const project = await getProject(name);
  const { stories } = await listStories(name, true); // fresh board: never act on a stale status
  const results: Result[] = [];
  const moved: { key: string; label: string | null; from: string; to: string; move: MoveId }[] = [];

  for (const key of [...new Set(keys as string[])]) {
    const item = stories.find((s) => s.key === key);
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key) || !key.startsWith(`${project.key}-`) || !item) {
      results.push({ key, ok: false, message: 'Not an item in this project.' });
      continue;
    }
    let target: string;
    if (item.move === 'manual') {
      const allowed = (await jiraTransitions(key).catch(() => [])).filter((t) => t.to !== item.status);
      const pick = typeof to === 'string' ? allowed.find((t) => t.to === to) : undefined;
      if (!pick) {
        results.push({ key, ok: false, message: `Choose where to move it: Jira allows ${allowed.map((t) => t.to).join(', ') || 'no moves'} from ${item.status}.` });
        continue;
      }
      target = pick.to;
    } else if (item.move) {
      target = MOVES.find((m) => m.id === item.move)!.to;
      // A destination only applies to manual items. Asking for any other one is refused, never swapped for the item's own move.
      if (to !== undefined && to !== target) {
        results.push({ key, ok: false, message: `${key} is not a manual item; its only human move is to ${target}.` });
        continue;
      }
    } else {
      results.push({ key, ok: false, message: `It is a ${item.type} in ${item.status}; the factory moves it from there, not a human.` });
      continue;
    }
    try {
      await jira(['transition', key, target]);
    } catch (e: any) {
      results.push({ key, ok: false, message: String(e.stderr || e.message).trim().split('\n')[0] });
      continue;
    }
    results.push({ key, ok: true, message: `Moved to ${target}.` });
    moved.push({ key, label: storyLabel(item.summary), from: item.status, to: target, move: item.move });
    // Plain comment with no -Agent: a person did this, and the card should say so.
    await jira(['comment', key, `Moved by a human in the Forgeline Console (${item.status} -> ${target}).`]).catch(() => undefined);
  }

  if (project.key) clearBoard(project.key);
  if (moved.length) {
    try {
      await recordMoves(name, moved);
    } catch (e) {
      // Jira already moved; the state file is a record of it. Say so instead of failing the request.
      for (const r of results) if (r.ok) r.message += ` (Jira updated, but the project's state file could not be: ${(e as Error).message})`;
    }
  }
  await mkdir(DATA_DIR, { recursive: true });
  await appendFile(
    join(DATA_DIR, 'authorizations.log'),
    results
      .map((r) => {
        const m = moved.find((x) => x.key === r.key);
        return `${new Date().toISOString()}\t${name}\t${r.key}\t${r.ok ? (m?.move ?? 'moved').toUpperCase() : 'REFUSED'}\t${m ? `${m.from} -> ${m.to}` : r.message}\n`;
      })
      .join(''),
  );
  return { results };
}

/** "Story 5: Role-Based App Shell" -> "Story 5" (the number the planning documents use). */
export function storyLabel(summary: string | undefined): string | null {
  return summary?.match(/^\s*(Story\s+\d+)\s*:/i)?.[1].replace(/\s+/g, ' ') ?? null;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Bring the project's state file in line with moves made in the console, so the record the
 * factory and the console read says what Jira says. Items moved into In Development join the
 * authorized list; every move is appended to an audit trail; unparked items leave the waves'
 * parked lists; and the orchestrator's notes that name an item as not (yet) authorized are
 * corrected.
 *
 * Read-modify-write, then an atomic rename. A factory run writes this file too; its next write
 * starts from what is on disk unless it holds an older copy in memory, and either way it re-reads
 * the Jira board before every wave, so Jira stays the source of truth.
 */
export async function recordMoves(
  name: string,
  moved: { key: string; label: string | null; from?: string; to?: string; move?: MoveId }[],
) {
  const file = join(projectDir(name), '.factory', 'state.json');
  const raw = await readFile(file, 'utf8');
  const state = JSON.parse(raw.replace(/^﻿/, ''));
  const at = new Date().toISOString();
  const day = at.slice(0, 10);
  const toBuild = moved.filter((m) => (m.to ?? 'In Development') === 'In Development');

  if (Array.isArray(state.authorized)) {
    for (const { key } of toBuild) if (!state.authorized.includes(key)) state.authorized.push(key);
  }
  state.human_authorizations = [
    ...(Array.isArray(state.human_authorizations) ? state.human_authorizations : []),
    ...moved.map((m) => ({
      story: m.key,
      ...(m.from ? { from: m.from } : {}),
      to: m.to ?? 'In Development',
      ...(m.move ? { move: m.move } : {}),
      by: 'human',
      via: 'factory-console',
      at,
    })),
  ];

  if (typeof state.phase_completed === 'string' && toBuild.length) {
    let text: string = state.phase_completed;
    const unmentioned: string[] = [];
    for (const { key } of toBuild) {
      const next = text.replace(new RegExp(`\\b${escapeRe(key)}\\s+NOT\\s+authori[sz]ed`, 'gi'), `${key} authorized by a human in the Forgeline Console ${day}`);
      if (next === text) unmentioned.push(key);
      text = next;
    }
    // The leading phase token is what the console parses, so new facts go at the end.
    if (unmentioned.length) text += `; ${unmentioned.join(', ')} authorized by a human in the Forgeline Console ${day}`;
    state.phase_completed = text;
  }

  if (Array.isArray(state.waves)) {
    for (const wave of state.waves) {
      // Unparked items are no longer parked. The factory writes entries with a reason after the key
      // ("CHUB-11 (token guard 2nd trip, 2026-10-15)"), so match the key at the start of the entry;
      // the key must end there, so CHUB-11 never matches CHUB-110.
      if (Array.isArray(wave.parked)) {
        const unparked = moved.filter((m) => m.move === 'unpark').map((m) => m.key);
        wave.parked = wave.parked.filter((p: unknown) => !(typeof p === 'string' && unparked.some((k) => parkedEntryIs(p, k))));
      }
      // Wave notes refer to stories by number ("story 5 awaiting authorization").
      for (const field of Object.keys(wave)) {
        if (typeof wave[field] !== 'string') continue;
        for (const { key, label } of toBuild) {
          const num = label?.match(/\d+/)?.[0];
          const who = num ? `(?:story\\s+${num}|${escapeRe(key)})` : escapeRe(key);
          wave[field] = wave[field].replace(new RegExp(`\\b${who}\\s+awaiting\\s+authori[sz]ation`, 'gi'), (m: string) => `${m.split(/\s+awaiting/i)[0]} authorized ${day}`);
        }
      }
    }
  }

  state.updatedAt = day;
  const tmp = `${file}.console-${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2) + '\n');
  await rename(tmp, file);
}

/** Kept for record-authorization.ts, which records an authorization made before the console did. */
export const recordAuthorizations = (name: string, moved: { key: string; label: string | null }[]) => recordMoves(name, moved);
