import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { FACTORY_ROOT } from './paths.js';
import { HttpError, projectDir } from './projects.js';

const run = promisify(execFile);
const GRAPH_TOOL = join(FACTORY_ROOT, 'brownfield', 'graph.mjs');

/**
 * The project's KNOWLEDGE GRAPH (brownfield/graph.mjs): files, symbols, routes,
 * requirements and how they connect. Built from the code alone (no model calls),
 * so building it from the console is cheap and safe; it works for factory-built
 * projects as well as adopted ones.
 */
export interface GraphResponse {
  built: boolean;
  builtAt: string | null;
  /** the commit the graph was built from, and the project's current HEAD: they differ when the graph is stale */
  commit: string | null;
  head: string | null;
  graph: Record<string, unknown> | null;
}

async function head(dir: string): Promise<string | null> {
  if (!existsSync(join(dir, '.git'))) return null;
  try {
    const { stdout } = await run('git', ['-C', dir, 'rev-parse', '--short', 'HEAD'], { windowsHide: true });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export async function getGraph(name: string): Promise<GraphResponse> {
  const dir = projectDir(name);
  const file = join(dir, '.factory', 'knowledge-graph.json');
  const h = await head(dir);
  if (!existsSync(file)) return { built: false, builtAt: null, commit: null, head: h, graph: null };
  let graph: Record<string, any>;
  try {
    graph = JSON.parse((await readFile(file, 'utf8')).replace(/^﻿/, ''));
  } catch {
    throw new HttpError(500, 'knowledge-graph.json is not valid JSON; rebuild it');
  }
  return {
    built: true,
    builtAt: typeof graph.builtAt === 'string' ? graph.builtAt : (await stat(file)).mtime.toISOString(),
    commit: typeof graph.commit === 'string' ? graph.commit : null,
    head: h,
    graph,
  };
}

const building = new Set<string>();

export async function buildGraph(name: string): Promise<GraphResponse> {
  const dir = projectDir(name);
  if (!existsSync(GRAPH_TOOL)) throw new HttpError(503, 'brownfield/graph.mjs not found');
  if (building.has(name)) throw new HttpError(409, 'The graph is already being built');
  building.add(name);
  try {
    await run(process.execPath, [GRAPH_TOOL, 'build', dir], { cwd: FACTORY_ROOT, windowsHide: true, timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
  } catch (e: any) {
    const msg = String(e.stderr || e.message).trim().split('\n').slice(-3).join(' ');
    throw new HttpError(500, `Building the knowledge graph failed: ${msg}`);
  } finally {
    building.delete(name);
  }
  return getGraph(name);
}
