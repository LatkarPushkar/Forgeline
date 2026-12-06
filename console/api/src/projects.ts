import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { OUTPUT_DIR, PROJECT_NAME_RE } from './paths.js';

const exec = promisify(execFile);

// Pipeline stages in order, each with the phase tokens the orchestrator writes
// to state.json.phase_completed when that stage finishes.
const STAGES = [
  { id: 'requirements', label: 'Requirements', tokens: ['1'] },
  { id: 'direction', label: 'Tech direction', tokens: ['1.5'] },
  { id: 'risk', label: 'Risk register', tokens: ['1.6'] },
  { id: 'plan', label: 'Product plan', tokens: ['1.7'] },
  { id: 'stories', label: 'Stories', tokens: ['2', '2.5'] },
  { id: 'spec', label: 'Specification', tokens: ['3', '3.5'] },
  { id: 'bootstrap', label: 'Bootstrap', tokens: ['4a'] },
  { id: 'design', label: 'UX design', tokens: ['4b', '4b.5'] },
  { id: 'review', label: 'Human review', tokens: ['4b.9'] },
  { id: 'foundation', label: 'Foundation slice', tokens: ['4c', '4c.5'] },
  { id: 'waves', label: 'Delivery waves', tokens: ['4d'] },
  { id: 'hardening', label: 'Security and validation', tokens: ['4e', '4f', '4g', '4g.5'] },
  { id: 'docs', label: 'User guide', tokens: ['4g.7'] },
  { id: 'publish', label: 'Publish', tokens: ['4h'] },
  { id: 'done', label: 'Done', tokens: ['5', '5.5', 'done'] },
] as const;

// approvals key -> the stage that approval completes
const APPROVAL_STAGE: Record<string, { stage: string; label: string }> = {
  requirements: { stage: 'requirements', label: 'Requirements' },
  analysis: { stage: 'direction', label: 'Tech direction' },
  product: { stage: 'plan', label: 'Product plan' },
  stories: { stage: 'stories', label: 'Stories' },
  spec: { stage: 'spec', label: 'Specification' },
};

const LINK_LABELS: Record<string, string> = {
  jira_board_url: 'Jira board',
  confluence_space_url: 'Confluence space',
  requirements_interview: 'Requirements interview',
  requirements: 'Requirements',
  tech_direction: 'Tech direction',
  product_plan: 'Product plan',
  risk_register: 'Risk register',
  spec: 'Technical specification',
  design_system: 'Design system',
  wireframes: 'Wireframes',
  user_flows: 'User flows',
  design_preview_url: 'Visual prototype',
  penpot_url: 'Penpot',
  bitbucket_url: 'Bitbucket repo',
  grafana_dashboard_url: 'Grafana app dashboard',
  grafana_pipeline_url: 'Grafana pipeline dashboard',
  user_guide: 'User guide',
  test_runs: 'Test run results',
  security_report: 'Security report',
  environments: 'Environments',
};

export interface Stage { id: string; label: string; state: 'done' | 'current' | 'todo' }
export interface ProjectSummary {
  name: string;
  key: string | null;
  /** greenfield: built from an idea; brownfield: an existing codebase the factory adopted */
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
  links: { id: string; label: string; url: string }[];
}
export interface ProjectDetail extends ProjectSummary {
  docs: { path: string; title: string }[];
  /** design/preview.html exists: the UX designer's rendered visual prototype */
  hasPrototype: boolean;
  commits: { sha: string; subject: string; date: string }[];
  retroFlags: Record<string, unknown>[];
  notes: string[];
}

const isUrl = (v: unknown): v is string => typeof v === 'string' && /^https?:\/\//i.test(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

// An ADOPTED (brownfield) project has its own lifecycle: import -> analysis ->
// Checkpoint B -> change requests. Its phase_completed is "imported" |
// "analyzed" | "adopted", which matches none of the greenfield stage tokens.
const BROWNFIELD_STAGES = [
  { id: 'import', label: 'Import' },
  { id: 'analysis', label: 'Codebase analysis' },
  { id: 'baseline', label: 'Baseline approval' },
  { id: 'changes', label: 'Change requests' },
] as const;
const CHANGE_STATUS: Record<string, string> = {
  'human-review': 'waiting for your authorization (Human Review)',
  'in-development': 'in development',
  parked: 'parked - needs your decision',
  done: 'done',
};

function deriveBrownfieldStages(state: Record<string, any>): { stages: Stage[]; current: number; note: string; finished: boolean; label: string } {
  const phase = String(state.phase_completed ?? '').toLowerCase();
  const changes: Record<string, any>[] = Array.isArray(state.changes) ? state.changes : [];
  let done = phase === 'imported' ? 0 : phase === 'analyzed' ? 1 : -1;
  if (phase === 'adopted' || state.approvals?.baseline === true) done = 2;
  const open = changes.filter((c) => c.status !== 'done');
  // All changes delivered (or none asked for yet): the project is ready for the next request.
  const finished = done >= 2 && open.length === 0 && changes.length > 0;
  const current = finished ? BROWNFIELD_STAGES.length - 1 : Math.min(done + 1, BROWNFIELD_STAGES.length - 1);
  const stages = BROWNFIELD_STAGES.map((s, i): Stage => ({ id: s.id, label: s.label, state: finished || i < current ? 'done' : i === current ? 'current' : 'todo' }));
  let label: string = BROWNFIELD_STAGES[current].label;
  let note = '';
  if (done === 1) note = 'Checkpoint B: approve the reconstructed baseline.';
  else if (done >= 2 && open.length) {
    const c = open[open.length - 1];
    label = `Change ${c.id}`;
    note = `Change ${c.id}: ${CHANGE_STATUS[c.status] ?? c.status}${c.parkedReason ? ` (${c.parkedReason})` : ''}.`;
  } else if (done >= 2) {
    const n = changes.filter((c) => c.status === 'done').length;
    label = n ? 'Ready for the next change' : 'Ready for a change request';
    note = n ? `${n} change${n === 1 ? '' : 's'} delivered.` : 'Baseline approved: send a change request or generate tasks.';
  }
  return { stages, current, note, finished, label };
}

function deriveStages(state: Record<string, any>): { stages: Stage[]; current: number; note: string; finished: boolean; label?: string } {
  if (state.origin?.type === 'brownfield') return deriveBrownfieldStages(state);
  const raw = String(state.phase_completed ?? '').trim();
  const m = raw.match(/^(done|\d+(?:\.\d+)?[a-h]?(?:\.\d+)?)/i);
  const token = m ? m[1].toLowerCase() : null;
  let doneThrough = -1; // index of the last completed stage
  let inProgress = false;
  if (token) {
    const idx = STAGES.findIndex((s) => (s.tokens as readonly string[]).includes(token));
    if (idx >= 0) {
      // "4c wave 0 IN PROGRESS ..." names the stage being worked, not a finished one.
      inProgress = /in progress/i.test(raw);
      doneThrough = inProgress ? idx - 1 : idx;
    }
  }
  // A note can move on past its leading token: "4b.9 passed (...); 4c wave 0 in progress". Later
  // stage tokens count too. Only lettered or dotted ones (4c, 4b.9, 1.5) are trusted mid-sentence;
  // a bare digit there is usually a count or a date, not a stage.
  for (const later of raw.matchAll(/(?:^|[\s;,(])(\d+(?:\.\d+)?[a-h](?:\.\d+)?|\d+\.\d+)\b([^;,)]{0,40})/gi)) {
    const idx = STAGES.findIndex((s) => (s.tokens as readonly string[]).includes(later[1].toLowerCase()));
    if (idx < 0) continue;
    const running = /in progress/i.test(later[2]);
    doneThrough = Math.max(doneThrough, running ? idx - 1 : idx);
  }
  // state.json writers have not always kept phase_completed current; approvals are a floor.
  for (const [k, v] of Object.entries(state.approvals ?? {})) {
    if (v === true && APPROVAL_STAGE[k]) {
      doneThrough = Math.max(doneThrough, STAGES.findIndex((s) => s.id === APPROVAL_STAGE[k].stage));
    }
  }
  const finished = token === 'done' || doneThrough >= STAGES.length - 1;
  const current = finished ? STAGES.length - 1 : doneThrough + 1;
  const stages = STAGES.map((s, i): Stage => ({
    id: s.id,
    label: s.label,
    state: finished || i < current ? 'done' : i === current ? 'current' : 'todo',
  }));
  const note = m ? raw.slice(m[0].length).replace(/^[\s\-+:]+/, '') : raw;
  return { stages, current, note, finished };
}

function collectLinks(state: Record<string, any>): ProjectSummary['links'] {
  const seen = new Map<string, string>();
  for (const [k, v] of Object.entries(state.links ?? {})) if (isUrl(v)) seen.set(k, v);
  for (const [k, v] of Object.entries(state)) if (k.endsWith('_url') && isUrl(v) && !seen.has(k)) seen.set(k, v);
  for (const [k, v] of Object.entries(state.workspaces_provisioned ?? {})) if (isUrl(v) && !seen.has(k)) seen.set(k, v);
  return [...seen].map(([id, url]) => ({
    id,
    url,
    label: LINK_LABELS[id] ?? id.replace(/_url$/, '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()),
  }));
}

export function projectDir(name: string): string {
  if (!PROJECT_NAME_RE.test(name)) throw new HttpError(400, 'Invalid project name');
  const dir = resolve(OUTPUT_DIR, name);
  if (!existsSync(join(dir, '.factory', 'state.json'))) throw new HttpError(404, `No factory project named "${name}"`);
  return dir;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function readJson(file: string): Promise<Record<string, any> | null> {
  try {
    // PowerShell-written files can carry a BOM.
    return JSON.parse((await readFile(file, 'utf8')).replace(/^﻿/, ''));
  } catch {
    return null;
  }
}

async function summarize(name: string): Promise<{ summary: ProjectSummary; state: Record<string, any>; dir: string } | null> {
  const dir = resolve(OUTPUT_DIR, name);
  const stateFile = join(dir, '.factory', 'state.json');
  const state = await readJson(stateFile);
  if (!state) return null;
  const tickets = (await readJson(join(dir, '.jira', 'tickets.json'))) ?? {};
  const { stages, current, note, finished, label } = deriveStages(state);
  const bugs = state.open_bugs ?? {};
  const openBugs = Array.isArray(bugs)
    ? bugs.map((b: any) => (typeof b === 'string' ? { key: b, summary: '' } : { key: String(b.key ?? ''), summary: String(b.summary ?? '') }))
    : Object.entries(bugs).map(([key, summary]) => ({ key, summary: String(summary) }));
  const waves: Record<string, unknown>[] = Array.isArray(state.waves) ? state.waves : [];
  const environments = [...new Set(waves.flatMap((w) => (Array.isArray(w.promoted) ? (w.promoted as string[]) : [])))];
  const mtime = (await stat(stateFile)).mtime.toISOString();
  const size = (o: unknown) => (o && typeof o === 'object' ? Object.keys(o).length : 0);
  return {
    dir,
    state,
    summary: {
      name,
      key: str(state.jira_project_key) ?? str(tickets.projectKey),
      origin: state.origin?.type === 'brownfield' ? 'brownfield' : 'greenfield',
      // An adopted project's "idea" is the adopt command as the orchestrator retyped it, which can
      // lose a Windows path's backslashes; the recorded origin is exact.
      type: str(state.project_type) ?? (state.origin?.type === 'brownfield' && str(state.origin?.source)
        ? `Adopted codebase${str(state.test_baseline?.profile?.language) ? ` (${state.test_baseline.profile.language})` : ''}: ${state.origin.source}`
        : null),
      idea: String(state.idea ?? ''),
      techStack: str(state.tech_stack),
      // updatedAt is hand-written by the orchestrator and often stale; the file mtime never is.
      updatedAt: mtime,
      stages,
      currentStage: label ?? stages[current].label,
      progressPct: finished ? 100 : Math.round((current / (stages.length - 1)) * 100),
      finished,
      phaseNote: note,
      // An adopted project has one approval checkpoint: the baseline (it stands in for #1, #2 and #5).
      approvals: state.origin?.type === 'brownfield'
        ? [{ id: 'baseline', label: 'Baseline (Checkpoint B)', approved: state.approvals?.baseline === true }]
        : Object.entries(APPROVAL_STAGE).map(([id, a]) => ({ id, label: a.label, approved: state.approvals?.[id] === true })),
      waves,
      environments,
      poolSize: typeof state.pool_size === 'number' ? state.pool_size : null,
      poolSizePending: typeof state.pool_size_pending === 'number' ? state.pool_size_pending : null,
      openBugs,
      retro: state.retro
        ? {
            cycle: Number(state.retro.cycle ?? 1),
            flags: Array.isArray(state.retro.flag_queue) ? state.retro.flag_queue.length : 0,
            storiesSince: Number(state.retro.stories_since_last_retro ?? 0),
          }
        : null,
      counts: { epics: size(tickets.epics), stories: size(tickets.stories), bugs: size(tickets.bugs) },
      featureFlags: str(state.feature_flags),
      fixAttempts: Number(state.fix_attempts ?? 0),
      links: collectLinks(state),
    },
  };
}

export async function listProjectNames(): Promise<string[]> {
  if (!existsSync(OUTPUT_DIR)) return [];
  const entries = await readdir(OUTPUT_DIR, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory() && PROJECT_NAME_RE.test(e.name) && existsSync(join(OUTPUT_DIR, e.name, '.factory', 'state.json')))
    .map((e) => e.name);
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const all = await Promise.all((await listProjectNames()).map(summarize));
  return all
    .filter((p) => p !== null)
    .map((p) => p.summary)
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
}

async function listDocs(dir: string): Promise<ProjectDetail['docs']> {
  const docs: ProjectDetail['docs'] = [];
  for (const sub of ['.factory', 'design', 'docs/user-guide']) {
    const full = join(dir, sub);
    if (!existsSync(full)) continue;
    for (const f of (await readdir(full)).filter((f) => f.toLowerCase().endsWith('.md')).sort()) {
      const title = f.replace(/\.md$/i, '').replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase());
      docs.push({ path: `${sub}/${f}`, title: sub === '.factory' ? title : `${title} (${sub})` });
    }
  }
  return docs;
}

async function gitLog(dir: string): Promise<ProjectDetail['commits']> {
  if (!existsSync(join(dir, '.git'))) return [];
  try {
    const { stdout } = await exec('git', ['-C', dir, 'log', '-n', '15', '--pretty=format:%h%x09%cI%x09%s'], { windowsHide: true });
    return stdout.split('\n').filter(Boolean).map((l) => {
      const [sha, date, ...rest] = l.split('\t');
      return { sha, date, subject: rest.join('\t') };
    });
  } catch {
    return [];
  }
}

export async function getProject(name: string): Promise<ProjectDetail> {
  projectDir(name);
  const p = await summarize(name);
  if (!p) throw new HttpError(500, `state.json for "${name}" is not valid JSON`);
  const { state, dir } = p;
  const notes = [state.config_note, ...(Array.isArray(state.infra_notes) ? state.infra_notes : [])].filter(
    (n): n is string => typeof n === 'string' && n.length > 0,
  );
  return {
    ...p.summary,
    docs: await listDocs(dir),
    hasPrototype: existsSync(join(dir, 'design', 'preview.html')),
    commits: await gitLog(dir),
    retroFlags: Array.isArray(state.retro?.flag_queue) ? state.retro.flag_queue : [],
    notes,
  };
}

// A prototype is a picture of the product, not the product: its links have nowhere real to go. In
// the console's frame a followed link would load some other page into the frame with no way back,
// so links that point inside the prototype scroll to their target and every other link, and any
// form submit, stays put.
const STAY_PUT = `<script>
document.addEventListener('click', function (e) {
  var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
  if (!a) return;
  var href = a.getAttribute('href') || '';
  e.preventDefault();
  if (href.charAt(0) === '#' && href.length > 1) {
    var target = document.getElementById(href.slice(1)) || document.getElementsByName(href.slice(1))[0];
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}, true);
document.addEventListener('submit', function (e) { e.preventDefault(); }, true);

// Keep the same part of the page in view when the frame changes width (Desktop / Tablet / Phone,
// full size). Text reflows at a new width, so a raw scroll offset would land somewhere else.
// Remember the landmark at the top of the view and how far into it the reader was, and restore that.
(function () {
  var last = null, restoring = false, settle = 0, resizedAt = 0;
  // The browser's own scroll anchoring would fight the restore below.
  document.documentElement.style.overflowAnchor = 'none';
  function landmarks() {
    var seen = [], all = document.querySelectorAll('section, h1, h2, h3, [id]');
    for (var i = 0; i < all.length; i++) if (seen.indexOf(all[i]) < 0 && all[i].offsetParent !== null) seen.push(all[i]);
    return seen;
  }
  function top(el) { return el.getBoundingClientRect().top + window.scrollY; }
  // The end of a landmark's stretch: the nearest landmark below it at the current width. Screens
  // can sit side by side at wide widths, so document order is not top-to-bottom order: compare
  // positions, never list order.
  function endOf(el, marks) {
    var start = top(el), end = document.documentElement.scrollHeight;
    for (var i = 0; i < marks.length; i++) { var t = top(marks[i]); if (t > start + 1 && t < end) end = t; }
    return end;
  }
  // Remember the element itself, not its position in the list: some elements are hidden at some
  // widths, which would shift every position after them.
  function remember(force) {
    // Scrolls caused by the width change itself (reflow, the restore) are not the reader moving.
    if (!force && (restoring || Date.now() - resizedAt < 700)) return;
    // the landmark whose top is closest above the top of the view
    var marks = landmarks(), y = window.scrollY, at = null, best = -Infinity;
    for (var i = 0; i < marks.length; i++) { var t = top(marks[i]); if (t <= y + 1 && t >= best) { best = t; at = marks[i]; } }
    if (!at) { last = { el: null, fraction: 0 }; return; }
    var start = top(at), end = endOf(at, marks);
    last = { el: at, fraction: end > start ? (y - start) / (end - start) : 0 };
  }
  function restore() {
    if (!last) return;
    restoring = true;
    if (!last.el || last.el.offsetParent === null) { if (!last.el) window.scrollTo(0, 0); }
    else {
      var start = top(last.el), end = endOf(last.el, landmarks());
      window.scrollTo(0, start + last.fraction * (end - start));
    }
    clearTimeout(settle);
    settle = setTimeout(function () { restoring = false; }, 250);
  }
  function onResize() {
    resizedAt = Date.now();
    restore();
    // Layout keeps settling for a moment after a width change (wrapping, the frame's own
    // width transition); land on the same spot again once it has.
    requestAnimationFrame(restore);
    setTimeout(restore, 200);
    setTimeout(restore, 450);
  }
  window.addEventListener('scroll', function () { remember(false); }, { passive: true });
  window.addEventListener('resize', onResize);
  window.addEventListener('load', function () { remember(false); });

  // The console says when it is about to change the frame's width and when it has. Asking first
  // means the position is taken at the old width, even if no scroll event was ever delivered.
  window.addEventListener('message', function (e) {
    if (e.source !== window.parent || typeof e.data !== 'string') return;
    if (e.data === 'fc-proto:before') { remember(true); window.parent.postMessage('fc-proto:ready', '*'); }
    else if (e.data === 'fc-proto:after') { onResize(); }
    else if (e.data === 'fc-proto:where') {
      remember(true);
      var t = last && last.el ? (last.el.id || last.el.textContent.replace(/\\s+/g, ' ').trim().slice(0, 60)) : 'top';
      window.parent.postMessage('fc-proto:at:' + t, '*');
    }
  });
})();
</script>`;

/** The visual prototype as a standalone page. preview.html is written as an HTML fragment. */
export async function readPrototype(name: string, policy: string): Promise<string> {
  const file = join(projectDir(name), 'design', 'preview.html');
  if (!existsSync(file)) throw new HttpError(404, 'This project has no visual prototype yet');
  const html = await readFile(file, 'utf8');
  // The console frames this through srcdoc, where response headers do not apply, so the policy rides in the page too.
  const csp = `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
  if (/<html[\s>]/i.test(html)) {
    const withPolicy = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + csp) : csp + html;
    return /<\/body>/i.test(withPolicy) ? withPolicy.replace(/<\/body>/i, STAY_PUT + '</body>') : withPolicy + STAY_PUT;
  }
  return `<!doctype html><html lang="en"><head>${csp}<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"></head><body style="margin:0">${html}${STAY_PUT}</body></html>`;
}

export async function readDoc(name: string, relPath: string): Promise<string> {
  const dir = projectDir(name);
  const full = resolve(dir, relPath);
  if (!full.startsWith(dir + sep) || !full.toLowerCase().endsWith('.md')) throw new HttpError(400, 'Invalid document path');
  if (!existsSync(full)) throw new HttpError(404, 'Document not found');
  return readFile(full, 'utf8');
}
