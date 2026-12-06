import chokidar from 'chokidar';
import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { getBoard } from './board.js';
import { closeAllDirect, closeDirect, getEnvironments, openDirect, setUpFixed } from './environments.js';
import { startMoveWatch } from './move-watch.js';
import { listChanges, moveChange } from './changes.js';
import { buildGraph, getGraph } from './graph.js';
import { getKanban } from './kanban.js';
import { getPortfolio, taskSetReport } from './portfolio.js';
import { getSetup, saveIntegration, testItem } from './setup.js';
import { checkUpdates, installJob, startInstall, updateReport } from './install.js';
import { getServices } from './services.js';
import { itemHistory, listStories, manualTransitions, moveItems } from './stories.js';
import { FACTORY_ROOT, OUTPUT_DIR, PORT, WEB_DIST } from './paths.js';
import { getProject, HttpError, listProjects, readDoc, readPrototype } from './projects.js';
import { bus, getRun, listRuns, loadRuns, reply, resolvePending, startRun, stopAll, stopRun } from './runs.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));

// This server can launch agents that run code on this machine, so it only talks
// to this machine: loopback bind (below), a Host check against DNS rebinding,
// and a custom header on writes that a cross-site page cannot send.
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`, 'localhost:4200', '127.0.0.1:4200']);
app.use('/api', (req, res, next) => {
  if (!HOSTS.has(String(req.headers.host))) return res.status(403).json({ error: 'Forbidden host' });
  if (req.method !== 'GET' && req.headers['x-factory-console'] !== '1') return res.status(403).json({ error: 'Missing console header' });
  // Writes must come from the console page itself: a browser always sends Origin on a POST.
  const origin = String(req.headers.origin ?? '').replace(/^https?:\/\//, '');
  if (req.method !== 'GET' && !HOSTS.has(origin)) return res.status(403).json({ error: 'Writes are only accepted from the console page' });
  next();
});

const wrap = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) =>
  Promise.resolve(fn(req, res)).catch(next);
const param = (req: Request, name: string) => String(req.params[name]);

app.get('/api/meta', (_req, res) => res.json({ factoryRoot: FACTORY_ROOT }));

// Is this process running the code on disk? API changes need a restart (web changes only a refresh),
// and a page newer than its server calls routes the server does not have yet.
const STARTED_AT = Date.now();
app.get('/api/server', wrap(async (_req, res) => {
  const changed = (await readdir(import.meta.dirname, { recursive: true }))
    .filter((f) => f.endsWith('.ts') && statSync(join(import.meta.dirname, f)).mtimeMs > STARTED_AT);
  res.json({ startedAt: new Date(STARTED_AT).toISOString(), stale: changed.length > 0, changed });
}));

// Setup: what the factory needs on this machine, what is missing, and saving/testing each integration.
app.get('/api/setup', wrap(async (_req, res) => res.json(await getSetup())));
app.post('/api/setup/:id', wrap(async (req, res) => {
  await saveIntegration(param(req, 'id'), req.body?.values);
  res.json({ ok: true });
}));
app.get('/api/setup/services', wrap(async (req, res) => res.json(await getServices(req.query.refresh === '1'))));
// Asking winget/npm happens only when a person presses Check for updates (?refresh=1); otherwise the last answer.
app.get('/api/setup/updates', wrap(async (req, res) => res.json(req.query.refresh === '1' ? await checkUpdates(true) : updateReport())));
app.post('/api/setup/:id/install', wrap(async (req, res) => res.status(202).json(startInstall(param(req, 'id'), req.body?.mode === 'update' ? 'update' : 'install'))));
app.get('/api/setup/:id/install', wrap(async (req, res) => res.json(installJob(param(req, 'id')))));
app.post('/api/setup/:id/test', wrap(async (req, res) => res.json(await testItem(param(req, 'id')))));

app.get('/api/projects', wrap(async (_req, res) => res.json(await listProjects())));
// Everything delivered or in progress, read from output/ alone (no Jira needed).
app.get('/api/portfolio', wrap(async (_req, res) => res.json(await getPortfolio())));
app.get('/api/tasksets/:name/report', wrap(async (req, res) => res.type('text/plain').send(await taskSetReport(param(req, 'name')))));
app.get('/api/projects/:name', wrap(async (req, res) => res.json(await getProject(param(req, 'name')))));
app.get('/api/projects/:name/doc', wrap(async (req, res) =>
  res.type('text/plain').send(await readDoc(param(req, 'name'), String(req.query.path ?? ''))),
));
// Agent-written HTML: served sandboxed (opaque origin, no network access) so it can never reach this API.
const PROTOTYPE_POLICY = [
  "default-src 'none'",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com data:',
  'img-src data: https:',
  "script-src 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com",
].join('; ');
app.get('/api/projects/:name/prototype', wrap(async (req, res) =>
  res
    .set('Content-Security-Policy', `sandbox allow-scripts; ${PROTOTYPE_POLICY}`)
    .type('html')
    .send(await readPrototype(param(req, 'name'), PROTOTYPE_POLICY)),
));
app.get('/api/projects/:name/board', wrap(async (req, res) => {
  const project = await getProject(param(req, 'name'));
  res.json(await getBoard(project.key, req.query.refresh === '1'));
}));

// A Kanban board for any project: Jira issues, or an adopted project's change requests. Read-only.
app.get('/api/projects/:name/kanban', wrap(async (req, res) => res.json(await getKanban(param(req, 'name'), req.query.refresh === '1'))));
// The knowledge graph (brownfield/graph.mjs): built from the code alone, so building it here is cheap.
app.get('/api/projects/:name/graph', wrap(async (req, res) => res.json(await getGraph(param(req, 'name')))));
app.post('/api/projects/:name/graph/build', wrap(async (req, res) => res.json(await buildGraph(param(req, 'name')))));

app.get('/api/projects/:name/stories', wrap(async (req, res) => res.json(await listStories(param(req, 'name'), req.query.refresh === '1'))));
// The human moves (docs/decisions/0004-human-moves-in-the-console.md). Each item's move is decided
// on the server from a fresh board read; `to` only applies to manual items.
app.post('/api/projects/:name/moves', wrap(async (req, res) =>
  res.json(await moveItems(param(req, 'name'), req.body?.keys, req.body?.to)),
));
// The human moves of an adopted project run without Jira (brownfield/change.mjs): decided on the
// server from a fresh read of its state file, recorded by change.mjs.
app.get('/api/projects/:name/changes', wrap(async (req, res) => res.json(await listChanges(param(req, 'name')))));
app.post('/api/projects/:name/changes/move', wrap(async (req, res) =>
  res.json(await moveChange(param(req, 'name'), String(req.body?.move ?? ''), req.body?.id === undefined ? undefined : String(req.body.id))),
));
app.get('/api/projects/:name/items/:key/transitions', wrap(async (req, res) =>
  res.json(await manualTransitions(param(req, 'name'), param(req, 'key'))),
));
// Status timeline and rework rounds (docs/decisions/0007-review-and-rework-visibility.md). Read-only.
app.get('/api/projects/:name/items/:key/history', wrap(async (req, res) =>
  res.json(await itemHistory(param(req, 'name'), param(req, 'key'))),
));

// Links to each environment's running app (docs/decisions/0005-environment-links-in-the-console.md).
app.get('/api/projects/:name/environments', wrap(async (req, res) => res.json(await getEnvironments(param(req, 'name')))));
app.post('/api/projects/:name/environments/:env/open', wrap(async (req, res) => res.json(await openDirect(param(req, 'name'), param(req, 'env')))));
app.post('/api/projects/:name/environments/close', wrap(async (req, res) => res.json(await closeDirect(param(req, 'name')))));
app.post('/api/projects/:name/environments/fixed', wrap(async (req, res) => res.json(await setUpFixed(param(req, 'name')))));

app.get('/api/runs', (_req, res) => res.json(listRuns()));
app.get('/api/runs/:id', (req, res) => res.json(getRun(param(req, 'id'))));
app.post('/api/runs', wrap(async (req, res) => res.status(201).json(await startRun(req.body ?? {}))));
app.post('/api/runs/:id/reply', (req, res) => res.json(reply(param(req, 'id'), String(req.body?.text ?? ''))));
app.post('/api/runs/:id/pending/:pid', (req, res) => res.json(resolvePending(param(req, 'id'), param(req, 'pid'), req.body ?? {})));
app.post('/api/runs/:id/stop', (req, res) => res.json(stopRun(param(req, 'id'))));

// One server-sent-event stream for everything that changes.
app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  const send = (type: string) => (data: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  const handlers = { run: send('run'), 'run-event': send('run-event'), projects: send('projects') };
  for (const [t, h] of Object.entries(handlers)) bus.on(t, h);
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(ping);
    for (const [t, h] of Object.entries(handlers)) bus.off(t, h);
  });
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

if (existsSync(WEB_DIST)) {
  app.use(express.static(WEB_DIST));
  app.use((_req, res) => res.sendFile(join(WEB_DIST, 'index.html')));
} else {
  app.use((_req, res) => res.status(503).type('text/plain').send('Web UI is not built yet. Run: npm run build (in console/)'));
}

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const status = err instanceof HttpError ? err.status : 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: err instanceof Error ? err.message : 'Unexpected error' });
});

loadRuns();
// Tell stopped runs about story moves made on the board (docs/decisions/0009-moves-outside-the-run.md).
startMoveWatch();

// state.json and tickets.json are what the orchestrator rewrites as a run progresses.
let debounce: NodeJS.Timeout | null = null;
chokidar
  .watch(OUTPUT_DIR, {
    ignoreInitial: true,
    depth: 2,
    ignored: (path, stats) => !!stats?.isFile() && !/[\\/]\.(factory|jira)[\\/][^\\/]+\.json$/.test(path),
  })
  .on('all', () => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => bus.emit('projects', {}), 400);
  });

const server = app.listen(PORT, '127.0.0.1', () => console.log(`Forgeline: http://localhost:${PORT}  (factory: ${FACTORY_ROOT})`));
for (const sig of ['SIGINT', 'SIGTERM'] as const)
  process.on(sig, () => {
    stopAll();
    closeAllDirect();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  });
