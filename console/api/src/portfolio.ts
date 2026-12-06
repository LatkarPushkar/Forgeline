import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { OUTPUT_DIR, PROJECT_NAME_RE } from './paths.js';
import { HttpError, listProjects } from './projects.js';

/**
 * The portfolio: everything the factory has delivered or is working on, read from
 * output/ alone (no Jira, no network), so it is always available.
 *
 *  - projects: each project with how it came in (built from an idea, or adopted),
 *    what it delivered, and its knowledge graph's headline numbers;
 *  - task sets: output/{name}/ folders made by task mode (validated coding tasks);
 *  - deliveries: one timeline of finished builds, delivered change requests and
 *    generated task sets, newest first.
 */
export interface PortfolioProject {
  name: string;
  origin: 'greenfield' | 'brownfield';
  finished: boolean;
  stage: string;
  updatedAt: string | null;
  changesDelivered: number;
  changesOpen: number;
  graph: { sourceFiles: number; testFiles: number; testedSourceFiles: number; routes: number; requirements: number } | null;
}
export interface TaskSet {
  name: string;
  repo: string;
  tasks: number;
  valid: number;
  types: Record<string, number>;
  /** solver results from evidence/results.json, when the set has been solved */
  solvers: { model: string; attempted: number; resolved: number; costUsd: number }[];
  hasReport: boolean;
  updatedAt: string | null;
}
export interface Delivery {
  at: string;
  kind: 'build' | 'change' | 'tasks';
  project: string;
  title: string;
  detail: string;
  /** where to open it in the console */
  link: string;
}
export interface Portfolio {
  projects: PortfolioProject[];
  taskSets: TaskSet[];
  deliveries: Delivery[];
}

async function readJson(file: string): Promise<Record<string, any> | null> {
  try {
    return JSON.parse((await readFile(file, 'utf8')).replace(/^﻿/, ''));
  } catch {
    return null;
  }
}

const isTaskSet = (dir: string) => existsSync(join(dir, 'tasks')) && (existsSync(join(dir, 'candidates.json')) || existsSync(join(dir, 'taskmode.json')));

/** Where a task set keeps REPORT.md: its own evidence/ folder, or the one its taskmode.json names. */
async function evidenceDir(dir: string): Promise<string> {
  const cfg = await readJson(join(dir, 'taskmode.json'));
  const rel = typeof cfg?.evidenceDir === 'string' ? cfg.evidenceDir : 'evidence';
  const full = resolve(dir, rel);
  // Never follow a config out of output/.
  return full.startsWith(OUTPUT_DIR) ? full : join(dir, 'evidence');
}

async function taskSet(name: string): Promise<TaskSet | null> {
  const dir = join(OUTPUT_DIR, name);
  if (!isTaskSet(dir)) return null;
  const cfg = await readJson(join(dir, 'taskmode.json'));
  const ids = (await readdir(join(dir, 'tasks'), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  let valid = 0;
  const types: Record<string, number> = {};
  let newest = 0;
  for (const id of ids) {
    const t = await readJson(join(dir, 'tasks', id, 'task.json'));
    const v = await readJson(join(dir, 'tasks', id, 'validation.json'));
    const type = String(t?.type ?? id.split('-')[0]);
    types[type] = (types[type] ?? 0) + 1;
    if (v?.valid === true || t?.status === 'valid') valid++;
    const at = Date.parse(String(v?.validatedAt ?? t?.createdAt ?? ''));
    if (at > newest) newest = at;
  }
  const ev = await evidenceDir(dir);
  const results = await readJson(join(ev, 'results.json'));
  const solvers = (Array.isArray(results?.byModel) ? results.byModel : [])
    .filter((m: Record<string, any>) => m.model !== 'oracle')
    .map((m: Record<string, any>) => ({ model: String(m.model), attempted: Number(m.attempted) || 0, resolved: Number(m.resolved) || 0, costUsd: Number(m.costUsd) || 0 }));
  const genAt = Date.parse(String(results?.generatedAt ?? ''));
  if (genAt > newest) newest = genAt;
  return {
    name,
    repo: String(cfg?.repoName ?? results?.repo ?? name.replace(/-tasks$/, '')),
    tasks: ids.length,
    valid,
    types,
    solvers,
    hasReport: existsSync(join(ev, 'REPORT.md')),
    updatedAt: newest ? new Date(newest).toISOString() : (await stat(dir)).mtime.toISOString(),
  };
}

export async function taskSetReport(name: string): Promise<string> {
  if (!PROJECT_NAME_RE.test(name)) throw new HttpError(400, 'Invalid task set name');
  const dir = join(OUTPUT_DIR, name);
  if (!isTaskSet(dir)) throw new HttpError(404, `No task set named "${name}"`);
  const file = join(await evidenceDir(dir), 'REPORT.md');
  if (!existsSync(file)) throw new HttpError(404, 'This task set has no report yet. Run: node taskmode/report.mjs');
  return readFile(file, 'utf8');
}

export async function getPortfolio(): Promise<Portfolio> {
  const summaries = await listProjects();
  const projects: PortfolioProject[] = [];
  const deliveries: Delivery[] = [];

  for (const p of summaries) {
    const dir = join(OUTPUT_DIR, p.name);
    const state = (await readJson(join(dir, '.factory', 'state.json'))) ?? {};
    const brownfield = state.origin?.type === 'brownfield';
    const changes: Record<string, any>[] = Array.isArray(state.changes) ? state.changes : [];
    const kg = await readJson(join(dir, '.factory', 'knowledge-graph.json'));
    const s = kg?.insights?.stats;
    projects.push({
      name: p.name,
      origin: brownfield ? 'brownfield' : 'greenfield',
      finished: p.finished,
      stage: p.currentStage,
      updatedAt: p.updatedAt,
      changesDelivered: changes.filter((c) => c.status === 'done').length,
      changesOpen: changes.filter((c) => c.status !== 'done').length,
      graph: s ? { sourceFiles: s.sourceFiles ?? 0, testFiles: s.testFiles ?? 0, testedSourceFiles: s.testedSourceFiles ?? 0, routes: s.routes ?? 0, requirements: s.requirements ?? 0 } : null,
    });
    for (const c of changes.filter((x) => x.status === 'done')) {
      const req = String(c.request ?? '');
      deliveries.push({
        at: String(c.doneAt ?? c.authorizedAt ?? c.plannedAt ?? p.updatedAt ?? ''),
        kind: 'change',
        project: p.name,
        title: `Change ${c.id}: ${req.length > 110 ? req.slice(0, 107) + '…' : req}`,
        detail: [
          c.gates?.integration?.addedTests ? `${c.gates.integration.addedTests} tests added` : '',
          c.gates?.prod && !/skipped/.test(String(c.gates.prod)) ? 'live in prod' : 'accepted in UAT',
          typeof c.costUsd === 'number' ? `$${c.costUsd.toFixed(2)} of agent time` : '',
        ].filter(Boolean).join(' · '),
        link: `/projects/${p.name}/board`,
      });
    }
    if (p.finished && !brownfield) {
      deliveries.push({
        at: p.updatedAt ?? '',
        kind: 'build',
        project: p.name,
        title: `${p.name} built and live in production`,
        detail: `${p.counts.stories} stories · ${p.waves.length} waves`,
        link: `/projects/${p.name}`,
      });
    }
  }

  const taskSets: TaskSet[] = [];
  if (existsSync(OUTPUT_DIR)) {
    for (const e of await readdir(OUTPUT_DIR, { withFileTypes: true })) {
      if (!e.isDirectory() || !PROJECT_NAME_RE.test(e.name)) continue;
      const t = await taskSet(e.name);
      if (!t) continue;
      taskSets.push(t);
      if (t.valid)
        deliveries.push({
          at: t.updatedAt ?? '',
          kind: 'tasks',
          project: t.repo,
          title: `${t.valid} validated coding task${t.valid === 1 ? '' : 's'} from ${t.repo}`,
          detail: t.solvers.length ? t.solvers.map((s) => `${s.model} ${s.resolved}/${s.attempted}`).join(' · ') : 'not solved yet',
          link: `/tasks/${t.name}`,
        });
    }
  }
  taskSets.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  deliveries.sort((a, b) => b.at.localeCompare(a.at));
  return { projects, taskSets, deliveries };
}
