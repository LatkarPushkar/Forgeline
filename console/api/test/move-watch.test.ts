// Board moves reach a stopped run (docs/decisions/0009-moves-outside-the-run.md).
// Scripted: Jira and the run are stubbed, so this needs no network and no Claude session.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const dataDir = mkdtempSync(join(tmpdir(), 'fc-move-watch-'));
process.env.FACTORY_CONSOLE_DATA = dataDir;
const watch = await import('../src/move-watch.js');
const runs = await import('../src/runs.js');

const T = (hhmm: string) => `2026-10-15T${hhmm}:00.000+0530`; // Jira's format
const iso = (hhmm: string) => new Date(Date.parse(`2026-10-15T${hhmm}:00+05:30`)).toISOString();
const story = { key: 'XY-1', type: 'Story', labels: [] as string[] };

test('human moves: the 0004 moves count; the factory\'s own attributed moves never do', () => {
  const statuses = [
    { at: T('08:30'), from: 'Parked', to: 'In Development' }, // human, Work items
    { at: T('08:31'), from: 'In Development', to: 'Code Review' }, // not a human move
    { at: T('08:32'), from: 'Human Review', to: 'In Development' }, // made by an agent
  ];
  const comments = [
    { at: T('08:30'), text: 'Moved by a human in the Factory Console (Parked -> In Development).' },
    { at: T('08:32'), text: 'Status -> In Development - by factory agent: coordinator' },
  ];
  const moves = watch.humanMovesIn(story, statuses, comments, iso('08:00'));
  assert.deepEqual(moves.map((m) => [m.from, m.to, m.via]), [['Parked', 'In Development', 'Work items']]);
});

test('human moves: a drag in Jira has no comment and is reported as the Jira board', () => {
  const moves = watch.humanMovesIn(story, [{ at: T('08:40'), from: 'Human Review', to: 'In Development' }], [], iso('08:00'));
  assert.equal(moves[0].via, 'Jira board');
});

test('human moves: only after the run stopped; manual items count for any move; bugs are not authorized', () => {
  assert.equal(watch.humanMovesIn(story, [{ at: T('07:59'), from: 'Parked', to: 'In Development' }], [], iso('08:00')).length, 0);
  assert.equal(watch.humanMovesIn({ ...story, labels: ['factory-manual'] }, [{ at: T('08:10'), from: 'To Do', to: 'Done' }], [], iso('08:00')).length, 1);
  assert.equal(watch.humanMovesIn({ ...story, type: 'Bug' }, [{ at: T('08:10'), from: 'Human Review', to: 'In Development' }], [], iso('08:00')).length, 0);
});

const move = (hhmm: string) => ({ key: 'XY-1', from: 'Parked', to: 'In Development', at: T(hhmm), via: 'Jira board' as const });
const waitingForMove = { status: 'waiting' as const, waitingFor: 'move' as const, stoppedAt: iso('08:00'), wokenAt: undefined };

test('guard 1 (settle): nothing is sent until the board has been quiet for 3 minutes', () => {
  assert.equal(watch.decide(waitingForMove, [move('08:30')], Date.parse(iso('08:32'))), 'settle');
  assert.equal(watch.decide(waitingForMove, [move('08:30')], Date.parse(iso('08:33'))), 'wake');
  // two bursts a minute apart: the clock starts again at the later one
  assert.equal(watch.decide(waitingForMove, [move('08:30'), move('08:31')], Date.parse(iso('08:33'))), 'settle');
  assert.equal(watch.decide(waitingForMove, [move('08:30'), move('08:31')], Date.parse(iso('08:34'))), 'wake');
});

test('guard 2 (wake only for a move): paused, or waiting for an answer or a checkpoint, is only noted', () => {
  const later = Date.parse(iso('09:00'));
  assert.equal(watch.decide({ ...waitingForMove, status: 'idle', waitingFor: undefined }, [move('08:30')], later), 'note');
  assert.equal(watch.decide({ ...waitingForMove, waitingFor: 'answer' }, [move('08:30')], later), 'note');
});

test('guard 3 (one wake per stop): after a wake, nothing more until the run stops again', () => {
  const later = Date.parse(iso('09:00'));
  assert.equal(watch.decide({ ...waitingForMove, wokenAt: iso('08:40') }, [move('08:45')], later), 'note');
  assert.equal(watch.decide({ ...waitingForMove, stoppedAt: iso('08:50'), wokenAt: iso('08:40') }, [move('08:55')], later), 'wake');
});

test('a move made while the factory was mid-turn is noted at the next stop, but never wakes it', () => {
  const later = Date.parse(iso('09:00'));
  const stoppedAt = iso('08:50');
  assert.equal(watch.decide({ ...waitingForMove, stoppedAt }, [move('08:30')], later), 'note', 'only a mid-turn move');
  assert.equal(watch.decide({ ...waitingForMove, stoppedAt }, [move('08:30'), move('08:52')], later), 'wake', 'plus one after the stop');
});

test('what the factory said decides what it waits for', () => {
  assert.equal(runs.waitingFor('Move CHUB-11 to In Development in Work items.\n[[waiting for a move]]'), 'move');
  assert.equal(runs.waitingFor('Stories are in the Human Review gate.'), 'move');
  assert.equal(runs.waitingFor('Approve the spec?\n[[waiting for you]]'), 'answer');
  assert.equal(runs.waitingFor('Checkpoint #3: approve the plan. The Human Review gate comes later.'), 'answer');
  assert.equal(runs.stripMarker('Move it.\n[[waiting for a move]]'), 'Move it.');
});

test('a long batch is summarised, so the message stays short', () => {
  const many = Array.from({ length: 33 }, (_, i) => ({ ...move('08:5' + (i % 10)), key: `XY-${101 + i}`, from: 'Human Review' }));
  const text = watch.describeMoves(many);
  assert.match(text, /and 27 more: /);
  assert.ok(text.length < 900, `message length ${text.length}`);
});

// ---- checkRun end to end, with Jira and the run stubbed ----

function stubs(opts: { search: string; histories: Record<string, string>; now: string }) {
  const calls = { searches: 0, histories: 0, wakes: [] as string[], notes: [] as string[], checked: [] as string[] };
  const deps = {
    jira: async (args: string[]) => {
      if (args[0] === 'search') return calls.searches++, opts.search;
      calls.histories++;
      return opts.histories[args[1]] ?? '';
    },
    now: () => Date.parse(iso(opts.now)),
    wake: (_id: string, m: string) => (calls.wakes.push(m), true),
    note: (_id: string, t: string) => void calls.notes.push(t),
    markChecked: (_id: string, until: string) => void calls.checked.push(until),
    projectKey: async () => 'X',
  };
  return { deps, calls };
}
const searchLine = (key: string, status: string) => `${key}|Story|${status}|Medium||factory-ai-generated|Story`;
const run = (over: object = {}) => ({ id: 'r' + Math.random(), project: 'p', status: 'waiting', waitingFor: 'move', stoppedAt: iso('08:00'), updatedAt: iso('08:00'), ...over }) as never;

test('checkRun: a settled batch wakes a run waiting for a move once, with one message, and notes it', async () => {
  const { deps, calls } = stubs({
    search: [searchLine('XY-1', 'In Development'), searchLine('XY-2', 'In Development')].join('\n'),
    histories: {
      'XY-1': `STATUS|${T('08:30')}|Parked|In Development\nCOMMENT|${T('08:30')}|Moved by a human in the Factory Console (Parked -> In Development).`,
      'XY-2': `STATUS|${T('08:31')}|Human Review|In Development`,
    },
    now: '08:40',
  });
  const res = await watch.checkRun(run(), deps);
  assert.equal(res.action, 'wake');
  assert.equal(calls.wakes.length, 1);
  assert.match(calls.wakes[0], /XY-1 Parked → In Development \(Work items, 08:30\); XY-2 Human Review → In Development \(Jira board, 08:31\)/);
  assert.match(calls.notes[0], /The factory has been told/);
  assert.equal(calls.checked.length, 1);
});

test('checkRun: a run waiting for an answer gets a note and no message', async () => {
  const { deps, calls } = stubs({ search: searchLine('XY-3', 'In Development'), histories: { 'XY-3': `STATUS|${T('08:30')}|Parked|In Development` }, now: '08:40' });
  const res = await watch.checkRun(run({ waitingFor: 'answer' }), deps);
  assert.equal(res.action, 'note');
  assert.equal(calls.wakes.length, 0);
  assert.match(calls.notes[0], /Not sent to the factory: it is waiting for your answer/);
});

test('checkRun: no moves, no history reads for unchanged items on the next minute, and no message', async () => {
  const r = run();
  const { deps, calls } = stubs({ search: searchLine('XY-4', 'In Development'), histories: { 'XY-4': `STATUS|${T('08:31')}|In Development|Code Review` }, now: '08:40' });
  assert.equal((await watch.checkRun(r, deps)).action, 'none');
  assert.equal((await watch.checkRun(r, deps)).action, 'none');
  assert.equal(calls.histories, 1, 'the unchanged item is not re-read');
  assert.equal(calls.wakes.length + calls.notes.length, 0);
});

test('wakeForMoves refuses unless the run waits for a move and has not been woken since it stopped', () => {
  const base = { mode: 'resume', title: 't', project: 'p', sessionId: null, createdAt: '', updatedAt: '', costUsd: 0, turns: 0, agentsSpawned: 0, lastMessage: '', pending: [], events: [] };
  writeFileSync(join(dataDir, 'runs.json'), JSON.stringify([
    { ...base, id: 'answer', status: 'waiting', waitingFor: 'answer' },
    { ...base, id: 'paused', status: 'idle' },
    { ...base, id: 'woken', status: 'waiting', waitingFor: 'move', stoppedAt: iso('08:00'), wokenAt: iso('08:10') },
    { ...base, id: 'nosession', status: 'waiting', waitingFor: 'move', stoppedAt: iso('08:00') },
  ]));
  runs.loadRuns();
  for (const id of ['answer', 'paused', 'woken']) assert.equal(runs.wakeForMoves(id, 'moves'), false, id);
  // waiting for a move, never woken, but no session to reopen: refused rather than failing
  assert.equal(runs.wakeForMoves('nosession', 'moves'), false);
  assert.deepEqual(runs.watchedRuns().map((r) => r.id).sort(), ['answer', 'nosession', 'paused', 'woken']);
});

test('human moves: the comment the console writes since the Forgeline rename is recognised too', () => {
  const moves = watch.humanMovesIn(story, [{ at: T('08:50'), from: 'Human Review', to: 'In Development' }],
    [{ at: T('08:50'), text: 'Moved by a human in the Forgeline Console (Human Review -> In Development).' }], iso('08:00'));
  assert.equal(moves[0].via, 'Work items');
});
