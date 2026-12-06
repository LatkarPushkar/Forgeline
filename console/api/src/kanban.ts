import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { COLUMN_ORDER, getBoard } from './board.js';
import { listChanges } from './changes.js';
import { getProject, HttpError, projectDir } from './projects.js';

/**
 * A Kanban board for any project, in the factory workflow's column order.
 *
 *  - A project with a Jira project: every story, bug and task from Jira (the same
 *    read-only glance the coordinator uses), placed in its status column.
 *  - An adopted project run without Jira: its change requests, placed by how far
 *    they got through the gates recorded by brownfield/change.mjs.
 *
 * Read-only. Moves stay where they are made today: the Jira board, Your moves,
 * or Change requests on the project's page.
 */
export interface KanbanCard {
  key: string;
  title: string;
  type: string;
  priority: string | null;
  labels: string[];
  /** sent back for rework at least once */
  cameBack: boolean;
  /** one short line under the title: what it is waiting for, or how it ended */
  note: string | null;
}
export interface Kanban {
  source: 'jira' | 'changes' | 'none';
  fetchedAt: string;
  columns: { status: string; cards: KanbanCard[] }[];
  /** why there are no cards: no Jira project, Jira unreachable, nothing requested yet */
  message: string | null;
  jiraKey: string | null;
}

const emptyColumns = () => COLUMN_ORDER.map((status) => ({ status, cards: [] as KanbanCard[] }));

function place(columns: Kanban['columns'], status: string, card: KanbanCard) {
  let col = columns.find((c) => c.status === status);
  // A status outside the factory workflow still gets a column, at the end.
  if (!col) columns.push((col = { status, cards: [] }));
  col.cards.push(card);
}

/** Where a change request stands, from the gates change.mjs records as it goes. */
export function changeColumn(c: Record<string, any>): string {
  const g = c.gates ?? {};
  if (c.status === 'done') return 'Done';
  if (c.status === 'parked') return 'Parked';
  if (c.status === 'human-review') return 'Human Review';
  if (c.status !== 'in-development') return 'To Do';
  const pending = Array.isArray(c.extraRework) && c.extraRework.some((r: Record<string, any>) => !r.startedAt);
  if (pending) return 'Return to Development';
  if (!g.integration?.ok) return 'In Development';
  if (g.review !== 'APPROVED') return 'Code Review';
  if (!/^PASS/.test(String(g.qa ?? ''))) return 'QA Review';
  // UAT pending, or accepted and on its way to prod: it is Done only once change.mjs says so.
  return 'PM Review';
}

const PRIORITY_RANK: Record<string, number> = { Highest: 0, High: 1, Medium: 2, Low: 3, Lowest: 4 };

export async function getKanban(name: string, refresh = false): Promise<Kanban> {
  const project = await getProject(name);
  const columns = emptyColumns();
  const fetchedAt = new Date().toISOString();

  if (project.key) {
    try {
      const b = await getBoard(project.key, refresh);
      if (!b.issues.length) {
        // An adopted project can have a Jira key and still keep its work as local change requests.
        if (await changeCards(name, columns)) return { source: 'changes', fetchedAt, columns, message: null, jiraKey: project.key };
        return { source: 'jira', fetchedAt: b.fetchedAt, columns, message: `Jira project ${project.key} has no stories, bugs or tasks yet.`, jiraKey: project.key };
      }
      const came = new Set(b.cameBack);
      for (const i of b.issues) {
        place(columns, i.status, {
          key: i.key,
          title: i.summary,
          type: i.type,
          priority: i.priority || null,
          labels: i.labels.filter((l) => /^(P[012]|FR-|size-|ff_)/.test(l)).slice(0, 4),
          cameBack: came.has(i.key),
          note: null,
        });
      }
      // Bugs first (they outrank new work), then by priority, then by key number.
      const num = (k: string) => Number(k.split('-')[1]) || 0;
      for (const c of columns)
        c.cards.sort((a, b) =>
          Number(b.type === 'Bug') - Number(a.type === 'Bug') ||
          (PRIORITY_RANK[a.priority ?? ''] ?? 9) - (PRIORITY_RANK[b.priority ?? ''] ?? 9) ||
          num(a.key) - num(b.key));
      return { source: 'jira', fetchedAt: b.fetchedAt, columns, message: null, jiraKey: project.key };
    } catch (e) {
      const why = e instanceof HttpError ? e.message : 'Jira could not be read';
      // An adopted project may have a Jira key and still keep its changes locally: fall through.
      const local = await changeCards(name, columns);
      if (local) return { source: 'changes', fetchedAt, columns, message: `${why}. Showing the change requests recorded locally.`, jiraKey: project.key };
      return { source: 'none', fetchedAt, columns, message: why, jiraKey: project.key };
    }
  }

  if (await changeCards(name, columns)) return { source: 'changes', fetchedAt, columns, message: null, jiraKey: null };
  const list = await listChanges(name).catch(() => null);
  const message = list?.brownfield
    ? 'No change requests yet. Send one from a new run (mode Change) or with brownfield/change.mjs plan.'
    : 'This project has no Jira project yet, so there are no work items to show. Stories appear here once Phase 2.5 creates them in Jira.';
  return { source: 'none', fetchedAt, columns, message, jiraKey: null };
}

/** Change requests as cards. Returns false when the project has none (or is not adopted). */
async function changeCards(name: string, columns: Kanban['columns']): Promise<boolean> {
  const list = await listChanges(name).catch(() => null);
  if (!list?.brownfield || !list.changes.length) return false;
  // listChanges carries what a human needs for a move; the gates come straight from the state file.
  const state = JSON.parse((await readFile(join(projectDir(name), '.factory', 'state.json'), 'utf8')).replace(/^﻿/, ''));
  const raw = new Map<string, Record<string, any>>((state.changes ?? []).map((c: Record<string, any>) => [String(c.id), c]));
  for (const c of list.changes) {
    const r = raw.get(c.id) ?? {};
    const col = changeColumn(r);
    const note =
      c.move === 'authorize' ? 'Waiting for your authorization'
        : c.move === 'rework' ? 'Parked by the reviewer: allow one more round?'
          : c.move === 'deliver' ? 'Approved and merged: resume delivery?'
            : col === 'Done' ? `Delivered${r.doneAt ? ' ' + String(r.doneAt).slice(0, 10) : ''}${typeof r.costUsd === 'number' ? ` · $${r.costUsd.toFixed(2)}` : ''}`
              : c.parkedReason ? `Parked: ${c.parkedReason}` : null;
    place(columns, col, {
      key: `Change ${c.id}`,
      title: c.request.length > 160 ? c.request.slice(0, 157) + '…' : c.request,
      type: 'Change',
      priority: null,
      labels: [],
      cameBack: c.reworkRounds > 0 || (Array.isArray(r.agents) && r.agents.filter((a: Record<string, any>) => a.agent === 'reviewer').length > 1),
      note,
    });
  }
  return true;
}
