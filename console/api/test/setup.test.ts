// The Setup page's config handling (console/api/src/setup.ts), against a throwaway factory folder.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'fc-setup-'));
process.env.FACTORY_ROOT = root;
process.env.FACTORY_CONSOLE_DATA = mkdtempSync(join(tmpdir(), 'fc-setup-data-'));
const { readPs1, updatePs1, integrationState, saveIntegration, getSetup } = await import('../src/setup.js');

test('reads set values, skips commented ones, keeps a # inside quotes', () => {
  const v = readPs1([
    '# a comment',
    '$env:A = "one"   # trailing note',
    "$env:B = 'it''s'",
    '# $env:C = "not set"',
    '$env:URL = "http://localhost:9001/#/dashboard"',
  ].join('\r\n'));
  assert.deepEqual(v, { A: 'one', B: "it's", URL: 'http://localhost:9001/#/dashboard' });
});

test('updates in place: existing line, commented template line, appended; comments survive', () => {
  const before = ['# header', '$env:A = "old"', '# $env:B = "<template>"', '# footer'].join('\r\n');
  const after = updatePs1(before, { A: 'new', B: "o'k $x", C: 'added' });
  assert.equal(after, ["# header", "$env:A = 'new'", "$env:B = 'o''k $x'", '# footer', "$env:C = 'added'", ''].join('\r\n'));
  // Single quotes: PowerShell takes the value literally, so a $ in a token is never expanded.
  assert.deepEqual(readPs1(after), { A: 'new', B: "o'k $x", C: 'added' });
  // null comments the setting out.
  assert.deepEqual(readPs1(updatePs1(after, { A: null })), { B: "o'k $x", C: 'added' });
});

test('state: example placeholders do not count as set', () => {
  const fields = [{ key: 'S', label: 's', required: true }, { key: 'T', label: 't', required: true }, { key: 'O', label: 'o', required: false }];
  assert.equal(integrationState(fields, {}), 'missing');
  assert.equal(integrationState(fields, { S: 'https://YOURCOMPANY.atlassian.net', T: 'paste-your-api-token-here' }), 'missing');
  assert.equal(integrationState(fields, { S: 'https://acme.atlassian.net' }), 'partial');
  assert.equal(integrationState(fields, { S: 'x', T: 'y' }), 'ok');
  assert.equal(integrationState([{ key: 'O', label: 'o', required: false }], {}), 'defaults');
});

test('save starts from the example file, refuses unknown keys, and never sends secrets back', async () => {
  mkdirSync(join(root, '.claude', 'slack'), { recursive: true });
  writeFileSync(join(root, '.claude', 'slack', 'config.local.ps1.example'), '# how to set up Slack\r\n# $env:SLACK_BOT_TOKEN = "xoxb-..."\r\n# $env:SLACK_CHANNEL = "C01234567"\r\n');
  await saveIntegration('slack', { SLACK_BOT_TOKEN: 'xoxb-secret-1234', SLACK_CHANNEL: 'C999' });
  const file = readFileSync(join(root, '.claude', 'slack', 'config.local.ps1'), 'utf8');
  assert.match(file, /^# how to set up Slack/);
  assert.match(file, /\$env:SLACK_BOT_TOKEN = 'xoxb-secret-1234'/);

  await assert.rejects(saveIntegration('slack', { PATH: 'x' }), /not a Slack setting/);
  await assert.rejects(saveIntegration('slack', { SLACK_CHANNEL: 'a\nb' }), /line breaks/);
  await assert.rejects(saveIntegration('nope', {}), /No integration/);

  const s = await getSetup();
  const slack = s.integrations.find((i) => i.id === 'slack')!;
  assert.equal(slack.state, 'ok');
  const token = slack.fields.find((f) => f.key === 'SLACK_BOT_TOKEN')!;
  assert.equal(token.value, null);
  assert.equal(token.display, 'set, ends in …1234');
  assert.ok(!JSON.stringify(s).includes('xoxb-secret-1234'), 'the secret never appears in the response');
});
