// Unparking clears the parked-list entry the factory wrote (docs/decisions/0004, later finding).
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.FACTORY_CONSOLE_DATA = mkdtempSync(join(tmpdir(), 'fc-parked-'));
const { parkedEntryIs } = await import('../src/stories.js');

test('a parked entry matches its key, with or without a reason after it', () => {
  assert.ok(parkedEntryIs('CHUB-11', 'CHUB-11'));
  assert.ok(parkedEntryIs('CHUB-11 (token guard 2nd trip, 2026-10-15)', 'CHUB-11'));
  assert.ok(parkedEntryIs('CHUB-11: token guard', 'CHUB-11'));
});

test('a parked entry never matches a longer key or a different one', () => {
  assert.equal(parkedEntryIs('CHUB-110 (token guard)', 'CHUB-11'), false);
  assert.equal(parkedEntryIs('CHUB-115', 'CHUB-11'), false);
  assert.equal(parkedEntryIs('CHUB-12 (gate)', 'CHUB-11'), false);
  assert.equal(parkedEntryIs('XCHUB-11', 'CHUB-11'), false);
});
