// Run status between turns (docs/decisions/0008-run-status-needs-you.md).
// Drives the console's real message loop with a scripted stand-in for the Agent SDK stream.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// Point the run store at a scratch folder BEFORE the module reads its paths.
const dataDir = mkdtempSync(join(tmpdir(), 'fc-run-status-'));
process.env.FACTORY_CONSOLE_DATA = dataDir;
const runs = await import('../src/runs.js');
type Run = Parameters<typeof runs.pumpForTests>[0];
type Live = Parameters<typeof runs.pumpForTests>[1];

const say = (text: string, sub = false) => ({ type: 'assistant', parent_tool_use_id: sub ? 'toolu_x' : null, message: { content: [{ type: 'text', text }] } });
const endTurn = (isError = false) => ({ type: 'result', subtype: isError ? 'error_during_execution' : 'success', is_error: isError, total_cost_usd: 0, num_turns: 1 });
const background = (...tasks: { id: string; ambient?: boolean }[]) => ({
  type: 'system', subtype: 'background_tasks_changed', session_id: 's', uuid: 'u',
  tasks: tasks.map((t) => ({ task_id: t.id, task_type: 'local_agent', description: t.id, ...(t.ambient ? { ambient: true } : {}) })),
});

function newRun(): Run {
  return {
    id: 'test', mode: 'resume', title: 't', project: 'p', status: 'running', sessionId: 's',
    createdAt: '', updatedAt: '', costUsd: 0, turns: 0, agentsSpawned: 0, lastMessage: '', pending: [], events: [],
  } as Run;
}

/** Feed the script; after each message, record the run's status as the loop left it. */
async function play(script: object[]) {
  const run = newRun();
  const seen: string[] = [];
  async function* stream() {
    for (const m of script) {
      yield m;
      seen.push(run.status);
    }
  }
  const state = {
    q: stream(), inbox: undefined, abort: new AbortController(), resolvers: new Map(), inputs: new Map(),
    alwaysAllow: new Set(), knownProjects: new Set(), background: new Set(), lastRaw: '', betweenTurns: false,
  } as unknown as Live;
  await runs.pumpForTests(run, state);
  return { run, seen };
}

test('1. a turn that ends with the marker is waiting for you, and the marker is hidden', async () => {
  const { run, seen } = await play([say('Checkpoint review is done. Approve the spec?\n[[waiting for you]]'), endTurn()]);
  assert.equal(seen[1], 'waiting');
  assert.equal(run.lastMessage, 'Checkpoint review is done. Approve the spec?');
  assert.ok(run.events.every((e) => !e.text.includes('[[waiting for you]]')));
});

test('2. a turn that ends while background work runs is working, then running again when the factory continues', async () => {
  const { seen } = await play([
    say('Started the reviewer on PR #3.'), background({ id: 'a1' }), endTurn(), // turn ends, reviewer still running
    background(), // reviewer finished
    say('The review is back: changes requested.'), endTurn(), // the factory continued by itself
  ]);
  assert.equal(seen[2], 'working', 'end of turn with a task running');
  assert.equal(seen[3], 'idle', 'the task finished before the next turn started');
  assert.equal(seen[4], 'running', 'a turn the factory started by itself');
  assert.equal(seen[5], 'idle', 'it asked nothing and nothing runs');
});

test('3. a turn that ends with nothing running and no question is paused', async () => {
  const { seen } = await play([say('Wave 0 deployed to dev. All 7 smoke checks passed.'), endTurn()]);
  assert.equal(seen[1], 'idle');
});

test('4. a gate the console already recognises counts as waiting without the marker', async () => {
  for (const text of ['Checkpoint #3: please approve the product plan.', 'Stories are in the Human Review gate.', 'Retrospective approval needed for cycle 1.']) {
    const { seen } = await play([say(text), endTurn()]);
    assert.equal(seen[1], 'waiting', text);
  }
});

test('4b. a gate mentioned earlier in the turn does not count; only the last message decides', async () => {
  const { seen } = await play([say('Checkpoint #3 approved, moving on.'), say('Building wave 1.'), background({ id: 'b' }), endTurn()]);
  assert.equal(seen[3], 'working');
});

test('4c. a gate named while work still runs is not that gate: only the marker stops the run then', async () => {
  const { seen } = await play([
    background({ id: 'spec' }),
    say("I can't take this as approval yet: the spec isn't finished. Checkpoint #5 gates all code. The spec-writer is still running."),
    endTurn(),
  ]);
  assert.equal(seen[2], 'working');
});

test('5. a question while background work runs is waiting for you', async () => {
  const { seen } = await play([background({ id: 'a1' }), say('Unpark CHUB-11 or descope it?\n[[waiting for you]]'), endTurn()]);
  assert.equal(seen[2], 'waiting');
});

test('5b. ambient tasks are not activity, and subagent text never decides the status', async () => {
  const { seen } = await play([background({ id: 'w', ambient: true }), say('[[waiting for you]]', true), say('Done for now.'), endTurn()]);
  assert.equal(seen[3], 'idle');
});

test('6. a turn that fails is an error, whatever the factory said', async () => {
  const { seen } = await play([say('Approve?\n[[waiting for you]]'), endTurn(true)]);
  assert.equal(seen[1], 'error');
});

test('6b. a pending question or permission (needs_input) is never overridden by background updates', async () => {
  const run = newRun();
  const seen: string[] = [];
  async function* stream() {
    run.status = 'needs_input'; // what canUseTool sets while the answer form is open
    yield background({ id: 'a1' });
    seen.push(run.status);
    yield background();
    seen.push(run.status);
  }
  const state = {
    q: stream(), inbox: undefined, abort: new AbortController(), resolvers: new Map(), inputs: new Map(),
    alwaysAllow: new Set(), knownProjects: new Set(), background: new Set(), lastRaw: '', betweenTurns: false,
  } as unknown as Live;
  await runs.pumpForTests(run, state);
  assert.deepEqual(seen, ['needs_input', 'needs_input']);
});

test('7. saved runs: waiting and idle survive a restart; running, working and needs_input become interrupted', () => {
  const mk = (id: string, status: string) => ({ ...newRun(), id, status, background: 2 });
  writeFileSync(join(dataDir, 'runs.json'), JSON.stringify([mk('w', 'waiting'), mk('i', 'idle'), mk('k', 'working'), mk('r', 'running'), mk('n', 'needs_input')]));
  runs.loadRuns();
  const status = (id: string) => runs.getRun(id).status;
  assert.deepEqual([status('w'), status('i'), status('k'), status('r'), status('n')], ['waiting', 'idle', 'interrupted', 'interrupted', 'interrupted']);
  assert.equal(runs.getRun('k').background, 0);
});
