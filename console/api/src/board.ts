import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { FACTORY_ROOT } from './paths.js';
import { HttpError } from './projects.js';

const exec = promisify(execFile);
const JIRA = join(FACTORY_ROOT, '.claude', 'jira', 'jira.ps1');
const CACHE_MS = 60_000;

// The factory workflow's statuses in board order (jira.ps1 ensure-workflow). Unknown statuses sort last.
export const COLUMN_ORDER = [
  'Parked', 'To Do', 'Ready for Development', 'Human Review', 'Return to Development',
  'In Development', 'Code Review', 'QA Review', 'PM Review', 'Done',
];

export interface Board {
  fetchedAt: string;
  columns: { status: string; stories: number; bugs: number; other: number }[];
  totals: { stories: number; storiesDone: number; bugsOpen: number };
  attention: { key: string; type: string; status: string; summary: string }[];
  /** every story, bug and task (sub-tasks left out), for drilling into a column */
  issues: { key: string; type: string; status: string; priority: string; summary: string; labels: string[] }[];
  /** keys sent back for rework at least once (docs/decisions/0007-review-and-rework-visibility.md) */
  cameBack: string[];
}

/**
 * Stages a rejection comes from. Moving into Return to Development from Human Review is a human's
 * own move at the gate, not a rejection, so it is not counted. To Do covers QA failures routed back
 * before a story was built (PULSE-7, PULSE-13).
 */
export const REJECTED_FROM = ['In Development', 'Code Review', 'QA Review', 'PM Review', 'To Do'];
export const CAME_BACK_LABEL = 'came-back';

/** Rework is picked up within seconds, so the board never shows it; Jira's history still does. */
async function cameBackKeys(key: string): Promise<string[]> {
  const changed = REJECTED_FROM.map((s) => `status CHANGED FROM "${s}" TO "Return to Development"`).join(' OR ');
  const out = await jira(['search', `project = ${key} AND (${changed} OR labels = "${CAME_BACK_LABEL}") ORDER BY key ASC`, '1000']);
  return out.split(/\r?\n/).map((l) => l.split('|')[0]).filter((k) => /^[A-Z][A-Z0-9]+-\d+$/.test(k));
}

const cache = new Map<string, { at: number; board: Board }>();

/** Forget a cached board after something changed it. */
export const clearBoard = (key: string) => cache.delete(key);

/** Run one command of the factory's own Jira client. Arguments go as an array, never through a shell. */
export async function jira(args: string[]): Promise<string> {
  if (!existsSync(JIRA)) throw new HttpError(503, 'Jira client not found');
  const { stdout } = await exec('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', JIRA, ...args], {
    cwd: FACTORY_ROOT, windowsHide: true, timeout: 45_000, maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
}

export async function getBoard(key: string | null, force = false): Promise<Board> {
  if (!key || !/^[A-Z][A-Z0-9]{1,9}$/.test(key)) throw new HttpError(404, 'This project has no Jira project key yet');
  if (!existsSync(JIRA)) throw new HttpError(503, 'Jira client not found');
  const hit = cache.get(key);
  if (hit && !force && Date.now() - hit.at < CACHE_MS) return hit.board;

  // Runs alongside the board search; a failed history search must not hide the board itself.
  const cameBackP = cameBackKeys(key).catch(() => [] as string[]);
  // Read-only glance through the factory's own client - same call the coordinator uses.
  let stdout: string;
  try {
    ({ stdout } = await exec(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', JIRA, 'search', `project = ${key} ORDER BY key ASC`, '500'],
      { cwd: FACTORY_ROOT, windowsHide: true, timeout: 45_000, maxBuffer: 8 * 1024 * 1024 },
    ));
  } catch (e: any) {
    throw new HttpError(502, `Jira is not reachable: ${String(e.stderr || e.message).trim().split('\n')[0]}`);
  }

  const cols = new Map<string, { stories: number; bugs: number; other: number }>();
  const attention: Board['attention'] = [];
  const issues: Board['issues'] = [];
  let stories = 0, storiesDone = 0, bugsOpen = 0;
  for (const line of stdout.split(/\r?\n/)) {
    // KEY|TYPE|STATUS|PRIORITY|PARENT|labels|summary
    const parts = line.split('|');
    if (parts.length < 7 || !/^[A-Z][A-Z0-9]+-\d+$/.test(parts[0])) continue;
    const [issueKey, type, status, priority] = parts;
    const summary = parts.slice(6).join('|');
    const col = cols.get(status) ?? { stories: 0, bugs: 0, other: 0 };
    const done = status.toLowerCase() === 'done';
    if (type === 'Story') {
      col.stories++; stories++;
      if (done) storiesDone++;
    } else if (type === 'Bug') {
      col.bugs++;
      if (!done) bugsOpen++;
    } else col.other++;
    cols.set(status, col);
    if (!/^sub-?task$/i.test(type) && type !== 'Epic') issues.push({ key: issueKey, type, status, priority, summary, labels: parts[5] ? parts[5].split(',').filter(Boolean) : [] });
    const needsHuman = ['Human Review', 'Parked', 'Return to Development'].includes(status) && type !== 'Sub-task' && type !== 'Subtask';
    if ((type === 'Bug' && !done) || needsHuman) attention.push({ key: issueKey, type, status, summary });
  }
  const rank = (s: string) => {
    const i = COLUMN_ORDER.indexOf(s);
    return i < 0 ? COLUMN_ORDER.length : i;
  };
  const cameBack = await cameBackP;
  const board: Board = {
    fetchedAt: new Date().toISOString(),
    columns: [...cols].map(([status, c]) => ({ status, ...c })).sort((a, b) => rank(a.status) - rank(b.status)),
    totals: { stories, storiesDone, bugsOpen },
    attention: attention.slice(0, 60),
    issues,
    cameBack,
  };
  cache.set(key, { at: Date.now(), board });
  return board;
}
