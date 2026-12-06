// Setup's Services: reading the factory's own `cicd.ps1 test` output (console/api/src/services.ts).
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.FACTORY_ROOT = mkdtempSync(join(tmpdir(), 'fc-services-'));
process.env.FACTORY_CONSOLE_DATA = mkdtempSync(join(tmpdir(), 'fc-services-data-'));
const { fromCicdTest } = await import('../src/services.js');

test('all up', () => {
  const t = fromCicdTest([
    'OK - docker found (Docker version 29.6.1)',
    'OK - docker daemon running',
    'OK - minikube cluster running (profile: minikube)',
    'OK - engine: tekton (Tekton Pipelines + cluster registry found; builds run in-cluster)',
  ].join('\r\n'));
  assert.equal(t.docker.state, 'up');
  assert.equal(t.cluster.state, 'up');
  assert.equal(t.tekton.state, 'up');
  assert.match(t.tekton.detail, /^engine: tekton/);
});

test('stopped cluster: Tekton cannot be known yet, docker not running is down', () => {
  const t = fromCicdTest([
    'NOT RUNNING - docker daemon (start Docker Desktop and retry)',
    'STOPPED - minikube cluster (auto-starts on first deploy, takes 2-5 min)',
    'NOTE - engine: decided at first build (cluster is stopped, so Tekton cannot be probed yet)',
  ].join('\n'));
  assert.deepEqual([t.docker.state, t.cluster.state, t.tekton.state], ['down', 'down', 'unknown']);
});

test('Tekton missing is down; no output at all is unknown, never up', () => {
  assert.equal(fromCicdTest("NOTE - engine: docker (Tekton Pipelines or the minikube 'registry' addon is missing; see .claude/cicd/README.md)").tekton.state, 'down');
  const none = fromCicdTest('');
  assert.deepEqual([none.docker.state, none.cluster.state, none.tekton.state], ['unknown', 'unknown', 'unknown']);
});

test('minikube never answered: the cluster is down with the reason, not unknown and not up', () => {
  const t = fromCicdTest('OK - docker daemon running\nOK - minikube found (v1.38.1)\nOK - kubectl found (v1.36.1)\n', true);
  assert.equal(t.docker.state, 'up');
  assert.equal(t.cluster.state, 'down');
  assert.match(t.cluster.detail, /did not answer within 45 s/);
  assert.equal(t.tekton.state, 'unknown');
});
