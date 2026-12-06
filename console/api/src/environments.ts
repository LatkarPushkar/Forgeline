import { execFile, execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { FACTORY_ROOT, OUTPUT_DIR } from './paths.js';
import { getProject, HttpError } from './projects.js';

/**
 * Links to each environment's running app (docs/decisions/0005-environment-links-in-the-console.md).
 * Fixed addresses go through the shared gateway (`cicd.ps1 gateway`); direct tunnels are opened on
 * demand (`cicd.ps1 open`). Every kubectl/minikube call goes through cicd.ps1; this module only
 * reads the files cicd.ps1 records and probes loopback ports.
 */
const exec = promisify(execFile);
const CICD = join(FACTORY_ROOT, '.claude', 'cicd', 'cicd.ps1');
export const ENVS = ['dev', 'qa', 'uat', 'prod'] as const;
type Env = (typeof ENVS)[number];

const isEnv = (e: string): e is Env => (ENVS as readonly string[]).includes(e);

async function cicd(args: string[], timeoutMs: number): Promise<string> {
  if (!existsSync(CICD)) throw new HttpError(503, 'CI/CD client not found');
  try {
    const { stdout } = await exec('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', CICD, ...args], {
      cwd: FACTORY_ROOT, windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024,
    });
    return stdout;
  } catch (e: any) {
    // PowerShell's Write-Error text: keep the message, drop the "At line:..." trace.
    const msg = String(e.stderr || e.message).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^(At |\+|CategoryInfo|FullyQualifiedErrorId)/.test(l));
    throw new HttpError(502, (msg.join(' ').replace(/^.*?cicd\.ps1 : /, '') || 'The CI/CD client failed.').slice(0, 400));
  }
}

const readJson = (path: string): any => {
  try {
    return JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, ''));
  } catch {
    return null;
  }
};

const gatewayPort = () => Number(readJson(join(OUTPUT_DIR, '.gateway.json'))?.port ?? process.env.CICD_GATEWAY_PORT ?? 8088);

/** GET http://127.0.0.1:<port><path> with an optional Host header; never throws. */
function localGet(port: number, path: string, host?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path, headers: host ? { host } : {}, timeout: 1500 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body.length < 4096 ? (body += d) : undefined));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve({ status: 0, body: '' }));
  });
}

/** The same bar as cicd.ps1: a 200 whose body is the health document, not an HTML page. */
const healthy = async (port: number, host?: string) => {
  const r = await localGet(port, '/health', host);
  return r.status === 200 && !/<!doctype|<html/i.test(r.body) && /status/i.test(r.body);
};
const gatewayUp = async (port: number) => {
  const r = await localGet(port, '/', 'factory-gateway-probe.localhost');
  return r.status === 404 && /nginx/i.test(r.body);
};

export interface EnvironmentAccess {
  env: Env;
  /** the promotion record says the build reached it */
  reached: boolean;
  /** fixed address through the gateway; live = it answers /health right now */
  fixed: { url: string; live: boolean };
  /** a direct tunnel recorded by `cicd.ps1 open`, if any */
  direct: { url: string; live: boolean } | null;
}

export async function getEnvironments(name: string) {
  const project = await getProject(name);
  const port = gatewayPort();
  const up = await gatewayUp(port);
  const access = readJson(join(OUTPUT_DIR, name, '.factory', 'access.json')) ?? {};
  const environments: EnvironmentAccess[] = await Promise.all(
    ENVS.map(async (env) => {
      const reached = project.environments.includes(env);
      const rec = access[env];
      return {
        env,
        reached,
        fixed: { url: `http://${env}.${name}.localhost:${port}`, live: up && reached && (await healthy(port, `${env}.${name}.localhost`)) },
        direct: rec?.port ? { url: `http://127.0.0.1:${rec.port}`, live: await healthy(Number(rec.port)) } : null,
      };
    }),
  );
  return { gateway: { up, port }, environments };
}

export async function openDirect(name: string, env: string) {
  await getProject(name);
  if (!isEnv(env)) throw new HttpError(400, 'Unknown environment.');
  const out = await cicd(['open', name, env], 60_000);
  const url = out.match(/^URL (http:\/\/127\.0\.0\.1:\d+)\s*$/m)?.[1];
  if (!url) throw new HttpError(502, 'The tunnel started but reported no address.');
  return { url, reused: /^REUSED /m.test(out) };
}

export async function closeDirect(name: string) {
  await getProject(name);
  await cicd(['close', name], 30_000);
  return getEnvironments(name);
}

/** Start the shared gateway (first run enables the ingress add-on) and give the project's environments their addresses. */
export async function setUpFixed(name: string) {
  await getProject(name);
  await cicd(['gateway', 'start'], 600_000);
  await cicd(['expose', name], 180_000);
  return getEnvironments(name);
}

/** On console stop: close the direct tunnels of every project. The shared gateway keeps running. */
export function closeAllDirect() {
  if (!existsSync(CICD) || !existsSync(OUTPUT_DIR)) return;
  for (const d of readdirSync(OUTPUT_DIR, { withFileTypes: true })) {
    if (!d.isDirectory() || !existsSync(join(OUTPUT_DIR, d.name, '.factory', 'access.json'))) continue;
    try {
      execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', CICD, 'close', d.name], {
        cwd: FACTORY_ROOT, windowsHide: true, timeout: 20_000, stdio: 'ignore',
      });
    } catch {
      /* best effort on the way out */
    }
  }
}
