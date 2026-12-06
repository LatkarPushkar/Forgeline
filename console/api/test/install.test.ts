// Setup's Install button (console/api/src/install.ts), with harmless stand-in recipes: nothing is installed.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.FACTORY_ROOT = mkdtempSync(join(tmpdir(), 'fc-install-'));
process.env.FACTORY_CONSOLE_DATA = mkdtempSync(join(tmpdir(), 'fc-install-data-'));
const { _setRecipe, installInfo, installJob, startInstall } = await import('../src/install.js');

const node = process.execPath;
async function finished(id: string) {
  for (let i = 0; i < 200; i++) {
    const j = installJob(id)!;
    if (j.state !== 'running') return j;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('install did not finish');
}

test('the real catalog: winget for tools, npm for Claude Code, nothing for built-ins', () => {
  assert.match(installInfo('git').installSteps[0], /winget install --id Git\.Git -e/);
  assert.match(installInfo('claude').installSteps[0], /^Claude Code: npm install -g @anthropic-ai\/claude-code$/);
  assert.equal(installInfo('powershell').installable, false);
  assert.equal(installInfo('npm').installable, false);
  assert.match(installInfo('git').updateSteps[0], /winget upgrade --id Git\.Git -e/);
  assert.match(installInfo('claude').updateSteps[0], /@anthropic-ai\/claude-code@latest$/);
  assert.equal(installInfo('mermaid').updatable, false);
  assert.equal(installInfo('penpot-server').installVerb, 'Start');
  assert.ok(installInfo('penpot-server').installSteps[0].endsWith('docker compose -p penpot -f .claude/penpot/docker-compose.yaml up -d'));
  assert.throws(() => startInstall('powershell'), /no installer/);
});

test('runs steps in order, skips what is already there, records failures and keeps going', async () => {
  _setRecipe('fake', {
    steps: [
      { label: 'present', cmd: [node, '-e', 'process.exit(9)'], check: `"${node}" --version` },
      { label: 'works', cmd: [node, '-e', 'console.log("hello from step")'] },
      { label: 'breaks', cmd: [node, '-e', 'console.error("boom"); process.exit(3)'] },
      { label: 'after', cmd: [node, '-e', 'console.log("still ran")'] },
    ],
    note: 'a note',
  });
  const started = startInstall('fake');
  assert.equal(started.state, 'running');
  assert.throws(() => startInstall('fake'), /already/, 'one install at a time');

  const j = await finished('fake');
  assert.equal(j.state, 'failed');
  assert.deepEqual(j.steps.map((s) => s.state), ['skipped', 'done', 'failed', 'done']);
  assert.equal(j.steps[2].detail, 'exit code 3');
  assert.ok(j.log.includes('hello from step') && j.log.includes('boom') && j.log.includes('still ran'));
  assert.equal(j.note, 'a note');

  _setRecipe('fake', { steps: [{ label: 'ok', cmd: [node, '-e', ''] }] });
  assert.equal((await finished(startInstall('fake').id)).state, 'done', 'a finished install can be run again');
  _setRecipe('fake', undefined);
});

test('update runs every update command even when the check passes, and only steps that have one', async () => {
  _setRecipe('fake2', {
    steps: [
      { label: 'tool', cmd: [node, '-e', 'process.exit(9)'], check: `"${node}" --version`, update: [node, '-e', 'console.log("updated")'] },
      { label: 'no update', cmd: [node, '-e', 'process.exit(9)'] },
    ],
  });
  const j = await finished(startInstall('fake2', 'update').id);
  assert.equal(j.mode, 'update');
  assert.equal(j.state, 'done');
  assert.deepEqual(j.steps.map((s) => [s.label, s.state]), [['tool', 'done']]);
  assert.ok(j.log.includes('updated'));
  _setRecipe('fake2', { steps: [{ label: 'x', cmd: [node, '-e', ''] }] });
  assert.throws(() => startInstall('fake2', 'update'), /nothing to update/);
  _setRecipe('fake2', undefined);
});

test('reads winget\'s upgrade row, and says "available" only when it names a newer version', async () => {
  const { parseUpgradeRow } = await import('../src/install.js');
  const out = 'Name Id      Version Available Source\r\n------------------------------\r\nGit  Git.Git 2.53.0  2.56.1    winget\r\n1 upgrades available.\r\n';
  assert.deepEqual(parseUpgradeRow(out), { installed: '2.53.0', latest: '2.56.1' });
  assert.deepEqual(parseUpgradeRow('Git  Git.Git 2.53.0  2.56.1\n1 upgrades available.'), { installed: '2.53.0', latest: '2.56.1' });
  assert.equal(parseUpgradeRow('No installed package found matching input criteria.'), null);
  assert.equal(parseUpgradeRow('Python  Python.Python.3.12\n1 upgrades available.'), null, 'no versions named: not "available"');
});
