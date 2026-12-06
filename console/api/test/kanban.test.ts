// Where an adopted project's change request sits on the Kanban board (console/api/src/kanban.ts).
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.FACTORY_CONSOLE_DATA = mkdtempSync(join(tmpdir(), 'fc-kanban-'));
const { changeColumn } = await import('../src/kanban.js');

test('the recorded status decides the human columns', () => {
  assert.equal(changeColumn({ status: 'human-review' }), 'Human Review');
  assert.equal(changeColumn({ status: 'parked', parkedReason: 'reviewer' }), 'Parked');
  assert.equal(changeColumn({ status: 'done', gates: {} }), 'Done');
  assert.equal(changeColumn({}), 'To Do');
});

test('a change in development moves along with the gates it has passed', () => {
  const dev = { status: 'in-development' };
  assert.equal(changeColumn({ ...dev, gates: {} }), 'In Development');
  assert.equal(changeColumn({ ...dev, gates: { integration: { ok: false } } }), 'In Development');
  assert.equal(changeColumn({ ...dev, gates: { integration: { ok: true } } }), 'Code Review');
  assert.equal(changeColumn({ ...dev, gates: { integration: { ok: true }, review: 'CHANGES_REQUESTED' } }), 'Code Review');
  assert.equal(changeColumn({ ...dev, gates: { integration: { ok: true }, review: 'APPROVED' } }), 'QA Review');
  assert.equal(changeColumn({ ...dev, gates: { integration: { ok: true }, review: 'APPROVED', qa: 'PASS' } }), 'PM Review');
  // Accepted in UAT but not yet marked done: still with the PM until change.mjs closes it.
  assert.equal(changeColumn({ ...dev, gates: { integration: { ok: true }, review: 'APPROVED', qa: 'PASS', uat: 'APPROVED' } }), 'PM Review');
});

test('an extra rework round a human allowed shows as Return to Development until it starts', () => {
  const c = { status: 'in-development', gates: { integration: { ok: true } } };
  assert.equal(changeColumn({ ...c, extraRework: [{ at: 'x' }] }), 'Return to Development');
  assert.equal(changeColumn({ ...c, extraRework: [{ at: 'x', startedAt: 'y' }] }), 'Code Review');
});
