// KNOWLEDGE GRAPH of a codebase: what exists, how it connects, what tests and
// requirements cover it. Built deterministically from the code (no model calls),
// so it is cheap to rebuild after every change and identical for the same commit.
//
//   node brownfield/graph.mjs build  <repoDir>             -> .factory/knowledge-graph.{json,md,html}
//   node brownfield/graph.mjs impact <repoDir> <file>...   -> what depends on these files, which tests
//                                                             and requirements they touch
//
// Nodes: area (folder), file (source | test), symbol (exported function/class/
// type), route (HTTP endpoint or page), requirement (FR-x.y), epic, feature
// (unbuilt, from the analyst's "Unbuilt" table).
// Edges: imports (file -> file), tests (test -> source), defines (file -> symbol),
// serves (file -> route), implements / verifies (file -> requirement),
// contains (epic -> requirement, area -> file), stub (feature -> file).
//
// Language-aware through the project profile (taskmode/profile.mjs): imports are
// followed for TypeScript/JavaScript, Python, Go and Java/Kotlin; anything else
// still gets files, symbols-by-regex, churn and test-by-name links.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadProfile, isSourceFile, isTestFile } from "../taskmode/profile.mjs";

const SKIP_DIRS = /^(node_modules|\.git|\.tf-worktrees|\.factory|dist|build|out|coverage|__pycache__|\.venv|venv|\.next|target|bin|obj|vendor)$/;

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------
export function buildGraph(repoDir, profile = loadProfile(repoDir)) {
  const all = walk(repoDir).map((p) => path.relative(repoDir, p).split(path.sep).join("/"));
  const sources = all.filter((f) => isSourceFile(profile, f));
  const tests = all.filter((f) => isTestFile(profile, f));
  const sourceSet = new Set(sources);
  const files = [...sources, ...tests];
  const text = new Map(files.map((f) => [f, readSafe(path.join(repoDir, f))]));
  const resolver = makeResolver(repoDir, profile, sourceSet, sources);

  const nodes = new Map();
  const edges = [];
  const edgeKeys = new Set();
  const node = (id, data) => { if (!nodes.has(id)) nodes.set(id, { id, ...data }); return nodes.get(id); };
  const edge = (from, to, type) => {
    const k = `${from}|${to}|${type}`;
    if (from !== to && !edgeKeys.has(k)) { edgeKeys.add(k); edges.push({ from, to, type }); }
  };

  const churn = gitChurn(repoDir);
  const comment = profile.family === "python" ? /^\s*(#|"""|''')/ : /^\s*(\/\/|\*|\/\*)/;
  for (const f of files) {
    const src = text.get(f);
    const kind = sourceSet.has(f) ? "source" : "test";
    const loc = src.split("\n").filter((l) => l.trim() && !comment.test(l)).length;
    node(`file:${f}`, { type: "file", path: f, kind, area: areaOf(profile, f, kind), loc, churn: churn.get(f) || 0 });
    node(`area:${areaOf(profile, f, kind)}`, { type: "area", name: areaOf(profile, f, kind) });
    edge(`area:${areaOf(profile, f, kind)}`, `file:${f}`, "contains");
    for (const s of symbolsOf(profile, f, src)) {
      node(`sym:${f}#${s.name}`, { type: "symbol", name: s.name, kind: s.kind, file: f, line: s.line });
      edge(`file:${f}`, `sym:${f}#${s.name}`, "defines");
    }
    for (const r of routesOf(f, src)) {
      node(`route:${r.method} ${r.path}`, { type: "route", method: r.method, path: r.path });
      edge(`file:${f}`, `route:${r.method} ${r.path}`, "serves");
    }
  }
  for (const f of files) {
    const targets = resolver.importsOf(f, text.get(f));
    if (!targets.size && !sourceSet.has(f)) for (const t of resolver.byName(f)) targets.add(t);
    for (const t of targets) {
      edge(`file:${f}`, `file:${t}`, "imports");
      if (!sourceSet.has(f)) edge(`file:${f}`, `file:${t}`, "tests");
    }
  }
  linkRequirements(repoDir, files, node, edge);

  const graph = {
    version: 1,
    repo: path.basename(repoDir),
    commit: git(repoDir, ["rev-parse", "--short", "HEAD"]) || null,
    builtAt: new Date().toISOString(),
    profile: { language: profile.language, runner: profile.test?.runner, srcDirs: profile.srcDirs, testDirs: profile.testDirs },
    nodes: [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id)),
    edges: edges.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.type.localeCompare(b.type)),
  };
  graph.insights = analyze(graph);
  return graph;
}

// ---------------------------------------------------------------------------
// Imports, per language
// ---------------------------------------------------------------------------
function makeResolver(repoDir, profile, sourceSet, sources) {
  const lang = profile.language;
  const exts = profile.sourceExtensions?.length ? profile.sourceExtensions : [];
  const has = (p) => sourceSet.has(p.replace(/^\.\//, ""));
  const goModule = lang === "go" ? (readSafe(path.join(repoDir, "go.mod")).match(/^module\s+(\S+)/m) || [])[1] : null;
  const byDir = new Map();
  for (const f of sources) {
    const d = path.posix.dirname(f);
    if (!byDir.has(d)) byDir.set(d, []);
    byDir.get(d).push(f);
  }
  const pyBases = (mod, fromDir) => {
    if (mod.startsWith(".")) {
      const ups = mod.match(/^\.+/)[0].length;
      let base = fromDir;
      for (let i = 1; i < ups; i++) base = path.posix.dirname(base);
      return [path.posix.join(base, mod.slice(ups).replace(/\./g, "/"))];
    }
    const p = mod.replace(/\./g, "/");
    return [p, ...profile.srcDirs.filter(Boolean).map((d) => d + p)];
  };

  function importsOf(file, src) {
    const out = new Set();
    const fromDir = path.posix.dirname(file);
    if (profile.family === "python") {
      for (const m of src.matchAll(/^\s*(?:from\s+(\.*[\w.]*)\s+import\s+\(?([\w*, \n]+?)\)?\s*$|import\s+([\w.]+))/gm)) {
        const mod = m[1] ?? m[3];
        const names = (m[2] || "").split(",").map((s) => s.trim().split(/\s+as\s+/)[0]).filter((n) => n && n !== "*");
        for (const b of pyBases(mod, fromDir)) {
          const clean = b.replace(/^\.?\//, "").replace(/\/$/, "");
          if (has(`${clean}.py`)) out.add(`${clean}.py`);
          else if (has(`${clean}/__init__.py`)) out.add(`${clean}/__init__.py`);
          for (const n of names) if (has(`${clean}/${n}.py`)) out.add(`${clean}/${n}.py`);
        }
      }
    } else if (lang === "go") {
      for (const m of src.matchAll(/"([^"\s]+)"/g)) {
        if (!goModule || !m[1].startsWith(goModule + "/")) continue;
        for (const f of byDir.get(m[1].slice(goModule.length + 1)) || []) out.add(f);
      }
      if (isTestLike(file)) for (const f of byDir.get(fromDir) || []) out.add(f);
    } else if (/^(java|kotlin)$/.test(lang)) { // exact: "javascript" must not match
      for (const m of src.matchAll(/^\s*import\s+(?:static\s+)?([\w.]+)\s*;?/gm)) {
        const p = m[1].replace(/\./g, "/");
        for (const f of sources) if (f.endsWith(`${p}.java`) || f.endsWith(`${p}.kt`)) out.add(f);
      }
    } else {
      for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm)) {
        const spec = m[1];
        let target = null;
        for (const [alias, to] of Object.entries(profile.aliases || {})) if (spec.startsWith(alias)) { target = to + spec.slice(alias.length); break; }
        if (!target && spec.startsWith(".")) target = path.posix.normalize(path.posix.join(fromDir, spec));
        if (!target) continue;
        const stem = target.replace(/\.(js|mjs|cjs)$/, "");
        for (const cand of [target, ...exts.map((e) => stem + e), ...exts.map((e) => `${target}/index${e}`)]) if (has(cand)) { out.add(cand.replace(/^\.\//, "")); break; }
      }
    }
    out.delete(file);
    return out;
  }
  // tests/test_cart.py, cart_test.go, cart.test.ts -> cart.*
  function byName(testFile) {
    const stem = path.posix.basename(testFile).replace(/^test_/, "").replace(/(_test|\.test|\.spec|Test|Tests)?\.[^.]+$/, "").replace(/\.(test|spec)$/, "");
    return new Set(sources.filter((f) => path.posix.basename(f).replace(/\.[^.]+$/, "") === stem));
  }
  return { importsOf, byName };
}
const isTestLike = (f) => /_test\.go$/.test(f);

// ---------------------------------------------------------------------------
// Symbols and routes (regex, per language family)
// ---------------------------------------------------------------------------
function symbolsOf(profile, file, src) {
  const out = [];
  const lines = src.split("\n");
  const push = (name, kind, i) => { if (name && !out.some((s) => s.name === name)) out.push({ name, kind, line: i + 1 }); };
  lines.forEach((l, i) => {
    let m;
    if (profile.family === "python") {
      if ((m = l.match(/^(?:async\s+)?def\s+([A-Za-z]\w*)/))) push(m[1], "function", i);
      else if ((m = l.match(/^class\s+([A-Za-z]\w*)/))) push(m[1], "class", i);
    } else if (profile.language === "go") {
      if ((m = l.match(/^func\s+(?:\([^)]*\)\s*)?([A-Z]\w*)/))) push(m[1], "function", i);
      else if ((m = l.match(/^type\s+([A-Z]\w*)\s+(struct|interface)?/))) push(m[1], m[2] || "type", i);
    } else if (/^(java|kotlin|csharp)$/.test(profile.language)) {
      if ((m = l.match(/^\s*public\s+(?:static\s+|final\s+|abstract\s+|sealed\s+)*(class|interface|enum|record)\s+(\w+)/))) push(m[2], m[1], i);
    } else {
      if ((m = l.match(/^export\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*(\w+)/))) push(m[1], "function", i);
      else if ((m = l.match(/^export\s+(?:default\s+)?(?:abstract\s+)?class\s+(\w+)/))) push(m[1], "class", i);
      else if ((m = l.match(/^export\s+(?:const|let|var)\s+(\w+)/))) push(m[1], "const", i);
      else if ((m = l.match(/^export\s+(?:type|interface|enum)\s+(\w+)/))) push(m[1], "type", i);
      else if ((m = l.match(/^(?:module\.)?exports\.(\w+)\s*=/))) push(m[1], "const", i);
    }
  });
  return out;
}

function routesOf(file, src) {
  const out = [];
  const add = (method, p) => { if (!out.some((r) => r.method === method && r.path === p)) out.push({ method, path: p }); };
  // Next.js app router: app/<segments>/route.ts (API) and page.tsx (page).
  let m = file.match(/(?:^|\/)app\/(.*?)\/?(route|page)\.(?:[cm]?[jt]sx?)$/);
  if (m && !/(^|\/)node_modules\//.test(file)) {
    const segs = m[1].split("/").filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("@"));
    const p = "/" + segs.join("/");
    if (m[2] === "page") add("PAGE", p);
    else for (const mm of src.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)) add(mm[1], p);
  }
  // Next.js pages router.
  if ((m = file.match(/(?:^|\/)pages\/(api\/.*)\.(?:[jt]sx?)$/))) add("ANY", "/" + m[1].replace(/\/index$/, ""));
  // Express / Fastify / Koa / Hono style.
  for (const mm of src.matchAll(/\b(?:app|router|server|fastify|api|route)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g)) add(mm[1].toUpperCase(), mm[2]);
  // Flask / FastAPI.
  for (const mm of src.matchAll(/@\w+\.(get|post|put|patch|delete|route)\(\s*['"]([^'"]+)['"]/g)) add(mm[1] === "route" ? "ANY" : mm[1].toUpperCase(), mm[2]);
  // Django urls.py.
  for (const mm of src.matchAll(/\b(?:re_)?path\(\s*r?['"]([^'"]*)['"]/g)) if (/urls\.py$/.test(file)) add("ANY", "/" + mm[1]);
  // Go net/http, gin, echo, chi.
  for (const mm of src.matchAll(/\bHandleFunc\(\s*"([^"]+)"/g)) add("ANY", mm[1]);
  for (const mm of src.matchAll(/\.(GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete)\(\s*"(\/[^"]*)"/g)) add(mm[1].toUpperCase(), mm[2]);
  // Spring.
  for (const mm of src.matchAll(/@(Get|Post|Put|Patch|Delete|Request)Mapping\(\s*(?:value\s*=\s*|path\s*=\s*)?"([^"]+)"/g)) add(mm[1] === "Request" ? "ANY" : mm[1].toUpperCase(), mm[2]);
  return out;
}

// ---------------------------------------------------------------------------
// Requirements: the codebase-analyst's reconstructed FRs, traced to files
// ---------------------------------------------------------------------------
function linkRequirements(repoDir, files, node, edge) {
  const md = readSafe(path.join(repoDir, ".factory", "requirements.md"));
  if (!md) return;
  const fileSet = new Set(files);
  const byBase = new Map();
  for (const f of files) {
    const b = path.posix.basename(f);
    byBase.set(b, byBase.has(b) ? null : f); // null = ambiguous
  }
  const resolve = (raw) => {
    const p = raw.replace(/:\d+(-\d+)?$/, "").replace(/^\.\//, "");
    if (fileSet.has(p)) return [p];
    if (p.includes("*") || p.endsWith("/")) {
      const re = new RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\0").replace(/\*/g, "[^/]*").replace(/\0/g, ".*") + (p.endsWith("/") ? ".*" : "") + "$");
      return files.filter((f) => re.test(f));
    }
    if (!p.includes("/") && byBase.get(p)) return [byBase.get(p)];
    return null;
  };
  // A file reference, not a symbol like `Catalog.add`: has a folder or a known file extension.
  const FILE_EXT = /\.(py|pyi|[cm]?[jt]sx?|go|java|kt|cs|rb|php|rs|swift|scala|c|h|cpp|hpp|vue|svelte|sql|json|ya?ml|toml|md|html|css|scss|sh|ps1)(:\d+(-\d+)?)?$/i;
  const pathsIn = (s) => [...s.matchAll(/`([^`\s]+)`/g)].map((m) => m[1]).filter((t) => FILE_EXT.test(t) || /\/(\*[^/]*)?$/.test(t) || (t.includes("/") && t.includes("*")));
  let epic = null;
  let section = "";
  for (const line of md.split(/\r?\n/)) {
    let m;
    if ((m = line.match(/^###\s+Epic\s+(E[\w.-]*)\s*[:\-–]\s*(.*)$/i))) {
      epic = m[1];
      node(`epic:${epic}`, { type: "epic", key: epic, title: m[2].trim() });
      section = "epic";
      continue;
    }
    if (/^###\s+Unbuilt/i.test(line)) { section = "unbuilt"; epic = null; continue; }
    if (/^#{2,3}\s/.test(line)) { section = ""; epic = null; continue; }
    if ((m = line.match(/^\s*[-*]\s+\**(FR-\d+(?:\.\d+)*)\**[:.\s]+(.*)$/))) {
      const id = m[1];
      const body = m[2];
      const cut = body.search(/tested by|verified by|tests?:/i);
      const impl = pathsIn(cut >= 0 ? body.slice(0, cut) : body);
      const tst = cut >= 0 ? pathsIn(body.slice(cut)) : [];
      const unresolved = [];
      node(`req:${id}`, { type: "requirement", key: id, title: body.replace(/\s*Implemented in[\s\S]*$/i, "").slice(0, 200).trim(), confidence: (body.match(/Confidence:\s*(\w+)/i) || [])[1] || null, unresolved });
      if (epic) edge(`epic:${epic}`, `req:${id}`, "contains");
      for (const [list, type] of [[impl, "implements"], [tst, "verifies"]]) for (const p of list) {
        const r = resolve(p);
        if (!r || !r.length) { if (!unresolved.includes(p)) unresolved.push(p); continue; }
        for (const f of r) edge(`file:${f}`, `req:${id}`, type);
      }
      continue;
    }
    // Unbuilt features, as a bullet ("- **Discount codes**: `shop/discounts.py` ...") or a table row.
    if (section === "unbuilt" && (m = line.match(/^[-*]\s+\*\*(.+?)\*\*\s*[:\-–]?\s*(.*)$/))) {
      const name = m[1].replace(/[:.]$/, "");
      const id = `feature:${name.toLowerCase().replace(/\(.*?\)/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
      node(id, { type: "feature", name, status: "unbuilt" });
      for (const p of pathsIn(m[2])) for (const f of resolve(p) || []) edge(id, `file:${f}`, "stub");
      continue;
    }
    if (section === "unbuilt" && line.startsWith("|") && !/^\|\s*-/.test(line)) {
      const cells = line.split("|").slice(1, -1).map((c) => c.trim());
      if (cells.length < 2 || /^feature/i.test(cells[0])) continue;
      const name = cells[0].replace(/\*\*/g, "");
      const id = `feature:${name.toLowerCase().replace(/\(.*?\)/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
      node(id, { type: "feature", name, status: "unbuilt" });
      for (const p of pathsIn(cells.slice(1).join(" "))) for (const f of resolve(p) || []) edge(id, `file:${f}`, "stub");
    }
  }
}

// ---------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------
function analyze(g) {
  const files = g.nodes.filter((n) => n.type === "file");
  const src = files.filter((n) => n.kind === "source");
  const imports = g.edges.filter((e) => e.type === "imports");
  const fanIn = new Map(), fanOut = new Map(), testedBy = new Map();
  const kindOf = new Map(files.map((n) => [n.id, n.kind]));
  for (const e of imports) {
    if (kindOf.get(e.from) === "source") {
      fanIn.set(e.to, (fanIn.get(e.to) || 0) + 1);
      fanOut.set(e.from, (fanOut.get(e.from) || 0) + 1);
    }
  }
  for (const e of g.edges.filter((x) => x.type === "tests")) testedBy.set(e.to, (testedBy.get(e.to) || 0) + 1);
  const routesBy = new Map();
  for (const e of g.edges.filter((x) => x.type === "serves")) routesBy.set(e.from, (routesBy.get(e.from) || 0) + 1);
  const short = (id) => id.replace(/^file:/, "");

  const hubs = src.map((n) => ({ file: n.path, fanIn: fanIn.get(n.id) || 0, tested: testedBy.has(n.id) }))
    .filter((h) => h.fanIn > 0).sort((a, b) => b.fanIn - a.fanIn || a.file.localeCompare(b.file)).slice(0, 12);
  const hotspots = src.map((n) => ({ file: n.path, churn: n.churn, fanIn: fanIn.get(n.id) || 0, loc: n.loc, tested: testedBy.has(n.id), score: n.churn * (1 + (fanIn.get(n.id) || 0)) }))
    .filter((h) => h.churn > 1).sort((a, b) => b.score - a.score || a.file.localeCompare(b.file)).slice(0, 12);
  const untested = src.filter((n) => !testedBy.has(n.id) && n.loc >= 8)
    .map((n) => ({ file: n.path, loc: n.loc, fanIn: fanIn.get(n.id) || 0 }))
    .sort((a, b) => b.fanIn - a.fanIn || b.loc - a.loc || a.file.localeCompare(b.file));
  const entryPoints = src.filter((n) => routesBy.has(n.id)).map((n) => n.path).sort();
  const unreferenced = src.filter((n) => !fanIn.has(n.id) && !routesBy.has(n.id) && !testedBy.has(n.id) && n.loc >= 3 && !/(^|\/)(index|main|__init__|__main__|app|server|cli|middleware|instrumentation|layout|config)\.[^/]+$|\.config\.|\.d\.ts$/.test(n.path))
    .map((n) => n.path).sort();
  const cycles = sccs(src.map((n) => n.id), imports.filter((e) => kindOf.get(e.from) === "source" && kindOf.get(e.to) === "source"))
    .filter((c) => c.length > 1).map((c) => c.map(short).sort()).sort((a, b) => b.length - a.length);
  const reqs = g.nodes.filter((n) => n.type === "requirement");
  const reqImpl = new Map(), reqTest = new Map();
  for (const e of g.edges) {
    if (e.type === "implements") reqImpl.set(e.to, (reqImpl.get(e.to) || 0) + 1);
    if (e.type === "verifies") reqTest.set(e.to, (reqTest.get(e.to) || 0) + 1);
  }
  const requirements = reqs.map((r) => ({ id: r.key, files: reqImpl.get(r.id) || 0, tests: reqTest.get(r.id) || 0, unresolved: r.unresolved || [] }));
  const coveredByReq = new Set(g.edges.filter((e) => e.type === "implements").map((e) => e.from));
  for (const e of g.edges) if (e.type === "stub") coveredByReq.add(e.to); // unbuilt stubs are accounted for
  const untracedSource = src.filter((n) => !coveredByReq.has(n.id) && n.loc >= 8).map((n) => n.path);
  return {
    stats: {
      sourceFiles: src.length,
      testFiles: files.length - src.length,
      sourceLoc: src.reduce((s, n) => s + n.loc, 0),
      symbols: g.nodes.filter((n) => n.type === "symbol").length,
      routes: g.nodes.filter((n) => n.type === "route").length,
      importEdges: imports.length,
      testedSourceFiles: src.filter((n) => testedBy.has(n.id)).length,
      requirements: reqs.length,
      unbuiltFeatures: g.nodes.filter((n) => n.type === "feature").length,
    },
    hubs, hotspots, untested, entryPoints, unreferenced, cycles, requirements,
    untracedSource: reqs.length ? untracedSource : [],
  };
}

// Tarjan's strongly connected components (iterative-safe for repo sizes).
function sccs(ids, edges) {
  const adj = new Map(ids.map((i) => [i, []]));
  for (const e of edges) adj.get(e.from)?.push(e.to);
  let index = 0;
  const idx = new Map(), low = new Map(), on = new Set(), stack = [], out = [];
  const strong = (v) => {
    idx.set(v, index); low.set(v, index); index++; stack.push(v); on.add(v);
    for (const w of adj.get(v) || []) {
      if (!idx.has(w)) { strong(w); low.set(v, Math.min(low.get(v), low.get(w))); }
      else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
    }
    if (low.get(v) === idx.get(v)) {
      const comp = [];
      let w;
      do { w = stack.pop(); on.delete(w); comp.push(w); } while (w !== v);
      out.push(comp);
    }
  };
  for (const v of ids) if (!idx.has(v)) strong(v);
  return out;
}

// ---------------------------------------------------------------------------
// Impact: who depends on these files (reverse transitive imports)
// ---------------------------------------------------------------------------
export function impact(g, changed) {
  const want = new Set(changed.map((f) => `file:${f.replace(/\\/g, "/").replace(/^\.\//, "")}`));
  const rev = new Map();
  for (const e of g.edges) if (e.type === "imports") {
    if (!rev.has(e.to)) rev.set(e.to, []);
    rev.get(e.to).push(e.from);
  }
  const kind = new Map(g.nodes.filter((n) => n.type === "file").map((n) => [n.id, n.kind]));
  const seen = new Set(want);
  const queue = [...want];
  while (queue.length) for (const d of rev.get(queue.shift()) || []) if (!seen.has(d)) { seen.add(d); queue.push(d); }
  const strip = (id) => id.replace(/^file:/, "");
  const dependents = [...seen].filter((id) => !want.has(id) && kind.get(id) === "source").map(strip).sort();
  const tests = [...seen].filter((id) => kind.get(id) === "test").map(strip).sort();
  const touched = new Set([...seen].filter((id) => kind.get(id) === "source"));
  const requirements = [...new Set(g.edges.filter((e) => e.type === "implements" && touched.has(e.from)).map((e) => e.to.replace(/^req:/, "")))].sort(sortFr);
  const routes = [...new Set(g.edges.filter((e) => e.type === "serves" && touched.has(e.from)).map((e) => e.to.replace(/^route:/, "")))].sort();
  const unknown = [...want].filter((id) => !kind.has(id)).map(strip);
  return { changed: [...want].map(strip), dependents, tests, requirements, routes, unknown };
}
const sortFr = (a, b) => a.localeCompare(b, undefined, { numeric: true });

export function describeImpact(i) {
  const list = (xs, n = 25) => (xs.length ? xs.slice(0, n).join(", ") + (xs.length > n ? `, ... (+${xs.length - n})` : "") : "none");
  return [
    `Changed: ${list(i.changed)}`,
    `Depends on them (transitively): ${list(i.dependents)}`,
    `Tests that exercise them: ${list(i.tests)}`,
    `Requirements touched: ${list(i.requirements)}`,
    `Routes affected: ${list(i.routes)}`,
    ...(i.unknown.length ? [`Not in the graph (new files?): ${list(i.unknown)}`] : []),
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Rendering: markdown summary (with a Mermaid module map) and an HTML explorer
// ---------------------------------------------------------------------------
export function toMarkdown(g) {
  const s = g.insights.stats;
  const I = g.insights;
  const L = [];
  L.push(`# Knowledge Graph: ${g.repo}`, "");
  L.push(`Built from commit \`${g.commit ?? "?"}\` (${g.profile.language}, tests via ${g.profile.runner}). Deterministic: rebuild with \`node brownfield/graph.mjs build <repo>\`. Ask what a change affects with \`node brownfield/graph.mjs impact <repo> <file>\`. Explore it in \`.factory/knowledge-graph.html\`.`, "");
  L.push("| | |", "|---|---|");
  L.push(`| Source files | ${s.sourceFiles} (${s.sourceLoc} lines of code) |`);
  L.push(`| Test files | ${s.testFiles} |`);
  L.push(`| Source files with a direct test | ${s.testedSourceFiles}/${s.sourceFiles} |`);
  L.push(`| Exported symbols | ${s.symbols} |`);
  L.push(`| Routes and pages | ${s.routes} |`);
  L.push(`| Import links | ${s.importEdges} |`);
  if (s.requirements) L.push(`| Requirements traced | ${s.requirements} |`);
  if (s.unbuiltFeatures) L.push(`| Unbuilt features | ${s.unbuiltFeatures} |`);
  L.push("");
  L.push("## Module map", "", "Folders and how they depend on each other (arrow = imports; number = import links).", "", "```mermaid", ...moduleMap(g), "```", "");
  if (I.entryPoints.length) {
    const routes = g.edges.filter((e) => e.type === "serves");
    L.push("## Entry points", "", "| Route | File |", "|---|---|");
    for (const e of routes.slice(0, 60)) L.push(`| \`${e.to.replace(/^route:/, "")}\` | \`${e.from.replace(/^file:/, "")}\` |`);
    if (routes.length > 60) L.push(`| ... | ${routes.length - 60} more |`);
    L.push("");
  }
  if (I.hubs.length) {
    L.push("## Hubs (most depended on)", "", "A change here ripples furthest; check `impact` first.", "", "| File | Imported by | Direct test |", "|---|---|---|");
    for (const h of I.hubs) L.push(`| \`${h.file}\` | ${h.fanIn} | ${h.tested ? "yes" : "**no**"} |`);
    L.push("");
  }
  if (I.hotspots.length) {
    L.push("## Hotspots (changed often × depended on)", "", "| File | Commits | Imported by | Direct test |", "|---|---|---|---|");
    for (const h of I.hotspots) L.push(`| \`${h.file}\` | ${h.churn} | ${h.fanIn} | ${h.tested ? "yes" : "**no**"} |`);
    L.push("");
  }
  if (I.requirements.length) {
    L.push("## Requirements → code and tests", "", "| Requirement | Files | Tests | Stale references |", "|---|---|---|---|");
    for (const r of I.requirements) L.push(`| ${r.id} | ${r.files} | ${r.tests || "**0**"} | ${r.unresolved.length ? r.unresolved.map((u) => `\`${u}\``).join(", ") : ""} |`);
    L.push("");
    if (I.untracedSource.length) L.push(`**Source files no requirement mentions** (${I.untracedSource.length}): ${I.untracedSource.slice(0, 30).map((f) => `\`${f}\``).join(", ")}${I.untracedSource.length > 30 ? ", ..." : ""}`, "");
  }
  const features = g.nodes.filter((n) => n.type === "feature");
  if (features.length) {
    L.push("## Unbuilt features and their stubs", "");
    for (const f of features) {
      const stubs = g.edges.filter((e) => e.from === f.id && e.type === "stub").map((e) => `\`${e.to.replace(/^file:/, "")}\``);
      L.push(`- **${f.name}**: ${stubs.length ? stubs.join(", ") : "no files found"}`);
    }
    L.push("");
  }
  L.push("## Risks the graph shows", "");
  L.push(`- **No direct test** (${I.untested.length} files with logic): ${I.untested.slice(0, 20).map((u) => `\`${u.file}\``).join(", ") || "none"}${I.untested.length > 20 ? ", ..." : ""}`);
  L.push(`- **Import cycles** (${I.cycles.length}): ${I.cycles.slice(0, 5).map((c) => c.map((f) => `\`${f}\``).join(" ↔ ")).join("; ") || "none"}`);
  L.push(`- **Nothing imports or tests these** (dead code or loaded by convention) (${I.unreferenced.length}): ${I.unreferenced.slice(0, 20).map((f) => `\`${f}\``).join(", ") || "none"}${I.unreferenced.length > 20 ? ", ..." : ""}`);
  L.push("");
  return L.join("\n");
}

function moduleMap(g) {
  const files = g.nodes.filter((n) => n.type === "file" && n.kind === "source");
  const areaOfId = new Map(files.map((n) => [n.id, n.area]));
  const size = new Map();
  for (const n of files) size.set(n.area, (size.get(n.area) || 0) + 1);
  const links = new Map();
  for (const e of g.edges) if (e.type === "imports" && areaOfId.has(e.from) && areaOfId.has(e.to)) {
    const a = areaOfId.get(e.from), b = areaOfId.get(e.to);
    if (a !== b) links.set(`${a}|${b}`, (links.get(`${a}|${b}`) || 0) + 1);
  }
  const degree = new Map();
  for (const [k, n] of links) for (const a of k.split("|")) degree.set(a, (degree.get(a) || 0) + n);
  const areas = [...size.keys()].sort((a, b) => (degree.get(b) || 0) + size.get(b) - ((degree.get(a) || 0) + size.get(a)) || a.localeCompare(b)).slice(0, 28);
  const keep = new Set(areas);
  const idOf = new Map(areas.sort().map((a, i) => [a, `a${i}`]));
  const out = ["flowchart LR"];
  for (const a of areas) out.push(`  ${idOf.get(a)}["${a.replace(/"/g, "'")} (${size.get(a)})"]`);
  for (const [k, n] of [...links].sort()) {
    const [a, b] = k.split("|");
    if (keep.has(a) && keep.has(b)) out.push(`  ${idOf.get(a)} -->|${n}| ${idOf.get(b)}`);
  }
  if (size.size > areas.length) out.push(`  more["... ${size.size - areas.length} smaller folders"]`);
  return out;
}

export function toHtml(g) {
  // Only what the explorer needs: files, areas, routes, requirements, symbols per file.
  const slim = {
    repo: g.repo, commit: g.commit, profile: g.profile, insights: g.insights,
    nodes: g.nodes.filter((n) => n.type !== "area"),
    edges: g.edges.filter((e) => e.type !== "contains" || e.from.startsWith("epic:")),
  };
  const data = JSON.stringify(slim).replace(/</g, "\\u003c");
  return HTML.replace("__TITLE__", `Knowledge graph: ${esc(g.repo)}`).replace("__DATA__", data);
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function writeGraph(repoDir, profile) {
  const g = buildGraph(repoDir, profile);
  const dir = path.join(repoDir, ".factory");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "knowledge-graph.json"), JSON.stringify(g, null, 1) + "\n");
  fs.writeFileSync(path.join(dir, "knowledge-graph.md"), toMarkdown(g));
  fs.writeFileSync(path.join(dir, "knowledge-graph.html"), toHtml(g));
  return g;
}
export function loadGraph(repoDir) {
  try { return JSON.parse(fs.readFileSync(path.join(repoDir, ".factory", "knowledge-graph.json"), "utf8")); } catch { return null; }
}
export function summaryLine(g) {
  const s = g.insights.stats;
  return `${s.sourceFiles} source files, ${s.testFiles} test files, ${s.importEdges} import links, ${s.routes} routes, ${s.testedSourceFiles}/${s.sourceFiles} source files with a direct test${s.requirements ? `, ${s.requirements} requirements traced` : ""}, ${g.insights.cycles.length} import cycles`;
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
function areaOf(profile, f, kind) {
  if (kind === "test") return "tests";
  let p = f;
  let stripped = "";
  for (const d of profile.srcDirs || []) if (d && p.startsWith(d)) { p = p.slice(d.length); stripped = d; break; }
  const parts = path.posix.dirname(p).split("/").filter((x) => x && x !== ".");
  if (!parts.length) return stripped ? stripped.replace(/\/$/, "").split("/").pop() : "(root)";
  return parts.slice(0, parts[0] === "app" && parts[1] === "api" ? 3 : 2).join("/");
}
function walk(d) {
  let entries = [];
  try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return []; }
  return entries.flatMap((e) => (e.isDirectory() ? (SKIP_DIRS.test(e.name) || e.name.startsWith(".tf-") ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]));
}
function readSafe(p) { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } }
function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout.trim() : "";
}
function gitChurn(cwd) {
  const out = new Map();
  for (const l of git(cwd, ["log", "--format=", "--name-only", "-n", "3000"]).split("\n")) if (l.trim()) out.set(l.trim(), (out.get(l.trim()) || 0) + 1);
  return out;
}

const HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>__TITLE__</title>
<style>
:root{--bg:#f7f7f5;--panel:#fff;--ink:#1d1f23;--muted:#62666d;--line:#e3e3df;--accent:#2f6fdf;--warn:#b5420f;--ok:#1f7a4d;--chip:#eef1f6}
@media (prefers-color-scheme:dark){:root{--bg:#141518;--panel:#1c1e22;--ink:#e8e9ec;--muted:#9a9ea6;--line:#2c2f35;--accent:#7aa7ff;--warn:#ff9a6b;--ok:#5fd39a;--chip:#262a31}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
header{padding:14px 16px;border-bottom:1px solid var(--line);display:flex;gap:16px;align-items:baseline;flex-wrap:wrap}
h1{font-size:17px;margin:0}header span{color:var(--muted)}
main{display:grid;grid-template-columns:minmax(240px,320px) 1fr;min-height:calc(100vh - 52px)}
@media (max-width:760px){main{grid-template-columns:1fr}aside{max-height:45vh;border-right:0;border-bottom:1px solid var(--line)}section{max-height:none}}
aside{border-right:1px solid var(--line);padding:12px 16px;overflow:auto;max-height:calc(100vh - 52px)}
section{padding:12px 16px;overflow:auto;max-height:calc(100vh - 52px)}
input{width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:6px;background:var(--panel);color:var(--ink);font:inherit}
.tabs{display:flex;gap:6px;margin:10px 0;flex-wrap:wrap}.tabs button{border:1px solid var(--line);background:var(--panel);color:var(--ink);border-radius:999px;padding:3px 10px;cursor:pointer;font:inherit;font-size:12px}
.tabs button[aria-pressed=true]{background:var(--accent);border-color:var(--accent);color:#fff}
ul{list-style:none;margin:0;padding:0}li.item{padding:5px 6px;border-radius:5px;cursor:pointer;word-break:break-all;font-size:13px}li.item:hover,li.item.sel{background:var(--chip)}
.k{font:12px ui-monospace,Consolas,monospace}.muted{color:var(--muted)}
.card{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:12px 14px;margin-bottom:12px}
.card h2{font-size:14px;margin:0 0 8px}.chips{display:flex;flex-wrap:wrap;gap:6px}
.chip{background:var(--chip);border-radius:5px;padding:2px 7px;font:12px ui-monospace,Consolas,monospace;cursor:pointer;word-break:break-all}
.stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px}.stat b{display:block;font-size:20px}
.warn{color:var(--warn)}.ok{color:var(--ok)}
svg text{fill:var(--ink);font:11px system-ui,sans-serif}svg line{stroke:var(--line)}svg circle{fill:var(--accent);fill-opacity:.85;cursor:pointer}
</style></head><body>
<header><h1 id="t"></h1><span id="sub"></span></header>
<main><aside>
<input id="q" placeholder="Search files, routes, requirements" aria-label="Search">
<div class="tabs" role="group" aria-label="Kind">
<button data-k="file" aria-pressed="true">Files</button><button data-k="route" aria-pressed="false">Routes</button><button data-k="requirement" aria-pressed="false">Requirements</button><button data-k="feature" aria-pressed="false">Unbuilt</button></div>
<ul id="list"></ul></aside>
<section id="detail"></section></main>
<script>
const G=__DATA__;
const byId=new Map(G.nodes.map(n=>[n.id,n]));
const out=new Map(),inn=new Map();
for(const e of G.edges){(out.get(e.from)||out.set(e.from,[]).get(e.from)).push(e);(inn.get(e.to)||inn.set(e.to,[]).get(e.to)).push(e)}
const $=s=>document.querySelector(s);let kind="file",sel=null;
$("#t").textContent="Knowledge graph: "+G.repo;
$("#sub").textContent=G.profile.language+" · tests via "+G.profile.runner+" · commit "+(G.commit||"?");
const label=n=>n.type==="file"?n.path:n.type==="route"?n.method+" "+n.path:n.type==="requirement"?n.key+" "+(n.title||""):n.type==="feature"?n.name:n.type==="epic"?n.key+" "+n.title:n.name;
function list(){const q=$("#q").value.toLowerCase();const items=G.nodes.filter(n=>n.type===kind&&label(n).toLowerCase().includes(q)).slice(0,400);
$("#list").innerHTML="";for(const n of items){const li=document.createElement("li");li.className="item"+(sel===n.id?" sel":"");li.textContent=label(n);if(n.type==="file"&&n.kind==="test")li.classList.add("muted");li.onclick=()=>show(n.id);$("#list").appendChild(li)}}
document.querySelectorAll(".tabs button").forEach(b=>b.onclick=()=>{kind=b.dataset.k;document.querySelectorAll(".tabs button").forEach(x=>x.setAttribute("aria-pressed",x===b));list()});
$("#q").oninput=list;
const chips=(ids)=>ids.length?'<div class="chips">'+ids.map(id=>'<span class="chip" data-id="'+id.replace(/"/g,"&quot;")+'">'+esc(label(byId.get(id)||{type:"x",name:id}))+"</span>").join("")+"</div>":'<span class="muted">none</span>';
const esc=s=>String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"})[c]);
const rel=(id,t,dir)=>((dir==="out"?out:inn).get(id)||[]).filter(e=>e.type===t).map(e=>dir==="out"?e.to:e.from);
function card(title,body){return '<div class="card"><h2>'+title+"</h2>"+body+"</div>"}
function show(id){sel=id;const n=byId.get(id);let h="";
if(n.type==="file"){const syms=rel(id,"defines","out").map(s=>byId.get(s));
h+=card(esc(n.path),'<span class="muted">'+n.kind+" · "+n.loc+" lines · "+n.churn+" commits · area "+esc(n.area)+"</span>");
h+=card("Imports",chips(rel(id,"imports","out")));
h+=card("Imported by",chips(rel(id,"imports","in")));
if(n.kind==="source")h+=card("Tested by",chips(rel(id,"tests","in")));else h+=card("Tests",chips(rel(id,"tests","out")));
h+=card("Routes served",chips(rel(id,"serves","out")));
h+=card("Requirements",chips([...rel(id,"implements","out"),...rel(id,"verifies","out")]));
h+=card("Exported symbols",syms.length?'<ul>'+syms.map(s=>'<li class="k">'+esc(s.kind)+" "+esc(s.name)+' <span class="muted">:'+s.line+"</span></li>").join("")+"</ul>":'<span class="muted">none</span>');
h+=card("If this file changes",impactHtml(id))}
else if(n.type==="requirement"){h+=card(esc(n.key),esc(n.title||"")+(n.confidence?'<p class="muted">Confidence: '+esc(n.confidence)+"</p>":""));
h+=card("Implemented in",chips(rel(id,"implements","in")));h+=card("Verified by",chips(rel(id,"verifies","in")));
if((n.unresolved||[]).length)h+=card('<span class="warn">Stale references</span>',esc(n.unresolved.join(", ")))}
else if(n.type==="route"){h+=card(esc(n.method+" "+n.path),"");h+=card("Served by",chips(rel(id,"serves","in")))}
else if(n.type==="feature"){h+=card(esc(n.name),'<span class="warn">Unbuilt</span>');h+=card("Stub files",chips(rel(id,"stub","out")))}
$("#detail").innerHTML=h;bind();list()}
function impactHtml(id){const seen=new Set([id]),q=[id];while(q.length){for(const d of rel(q.shift(),"imports","in"))if(!seen.has(d)){seen.add(d);q.push(d)}}
const xs=[...seen].filter(x=>x!==id);const t=xs.filter(x=>byId.get(x)?.kind==="test"),s=xs.filter(x=>byId.get(x)?.kind==="source");
return "<p><b>"+s.length+"</b> files depend on it, <b>"+t.length+"</b> test files exercise it.</p>"+chips(s.slice(0,60))}
function bind(){document.querySelectorAll(".chip[data-id]").forEach(c=>c.onclick=()=>{const n=byId.get(c.dataset.id);if(n){kind=n.type==="epic"?"requirement":n.type;document.querySelectorAll(".tabs button").forEach(x=>x.setAttribute("aria-pressed",x.dataset.k===kind));show(n.id)}})}
function overview(){const s=G.insights.stats,I=G.insights;const st=(v,l)=>'<div class="stat"><b>'+v+'</b><span class="muted">'+l+"</span></div>";
let h=card("Overview",'<div class="stats">'+st(s.sourceFiles,"source files")+st(s.testFiles,"test files")+st(s.testedSourceFiles+"/"+s.sourceFiles,"with a direct test")+st(s.routes,"routes and pages")+st(s.importEdges,"import links")+st(s.requirements,"requirements")+st(s.unbuiltFeatures,"unbuilt features")+st(I.cycles.length,"import cycles")+"</div>");
h+=card("Module map",areaSvg());
h+=card("Hubs (most depended on)",chips(I.hubs.map(x=>"file:"+x.file)));
h+=card("Hotspots (changed often)",chips(I.hotspots.map(x=>"file:"+x.file)));
h+=card('<span class="warn">No direct test</span>',chips(I.untested.slice(0,60).map(x=>"file:"+x.file)));
if(I.cycles.length)h+=card('<span class="warn">Import cycles</span>',I.cycles.slice(0,8).map(c=>chips(c.map(f=>"file:"+f))).join("<br>"));
$("#detail").innerHTML=h;bind()}
function areaSvg(){const files=G.nodes.filter(n=>n.type==="file"&&n.kind==="source");const area=new Map(files.map(n=>[n.id,n.area]));const size=new Map();files.forEach(n=>size.set(n.area,(size.get(n.area)||0)+1));
const L=new Map();for(const e of G.edges)if(e.type==="imports"&&area.has(e.from)&&area.has(e.to)){const a=area.get(e.from),b=area.get(e.to);if(a!==b){const k=a+"|"+b;L.set(k,(L.get(k)||0)+1)}}
const names=[...size.keys()].sort((a,b)=>size.get(b)-size.get(a)).slice(0,30);const W=760,H=420;const P=names.map((n,i)=>({n,x:W/2+Math.cos(i*2.4)*(60+i*6),y:H/2+Math.sin(i*2.4)*(40+i*5),vx:0,vy:0}));const ix=new Map(P.map((p,i)=>[p.n,i]));
const links=[...L].map(([k,w])=>{const[a,b]=k.split("|");return[ix.get(a),ix.get(b),w]}).filter(l=>l[0]!=null&&l[1]!=null);
for(let it=0;it<300;it++){for(let i=0;i<P.length;i++)for(let j=i+1;j<P.length;j++){const a=P[i],b=P[j];let dx=a.x-b.x,dy=a.y-b.y,d=Math.hypot(dx,dy)||1;const f=1800/(d*d);a.vx+=dx/d*f;a.vy+=dy/d*f;b.vx-=dx/d*f;b.vy-=dy/d*f}
for(const[i,j]of links){const a=P[i],b=P[j];const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)||1,f=(d-110)*0.01;a.vx+=dx/d*f;a.vy+=dy/d*f;b.vx-=dx/d*f;b.vy-=dy/d*f}
for(const p of P){p.vx+=(W/2-p.x)*0.004;p.vy+=(H/2-p.y)*0.004;p.x=Math.max(40,Math.min(W-40,p.x+p.vx*0.5));p.y=Math.max(20,Math.min(H-20,p.y+p.vy*0.5));p.vx*=0.6;p.vy*=0.6}}
let s='<svg viewBox="0 0 '+W+" "+H+'" width="100%" role="img" aria-label="Folders and their import links">';
for(const[i,j,w]of links)s+='<line x1="'+P[i].x+'" y1="'+P[i].y+'" x2="'+P[j].x+'" y2="'+P[j].y+'" stroke-width="'+Math.min(4,0.6+w/3)+'"/>';
for(const p of P){const r=4+Math.sqrt(size.get(p.n))*2.2;s+='<g><title>'+esc(p.n)+" ("+size.get(p.n)+' files)</title><circle cx="'+p.x+'" cy="'+p.y+'" r="'+r+'" data-area="'+esc(p.n)+'"/><text x="'+(p.x+r+3)+'" y="'+(p.y+4)+'">'+esc(p.n)+"</text></g>"}
return s+"</svg><p class='muted'>Circle size = files; line width = import links. Click a folder to list its files.</p>"}
document.addEventListener("click",e=>{const a=e.target.closest("circle[data-area]");if(a){kind="file";document.querySelectorAll(".tabs button").forEach(x=>x.setAttribute("aria-pressed",x.dataset.k==="file"));$("#q").value=a.dataset.area==="(root)"?"":a.dataset.area+"/";list()}});
$("#t").onclick=overview;$("#t").style.cursor="pointer";list();overview();
</script></body></html>`;

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, repoArg, ...rest] = process.argv.slice(2);
  if (!cmd || !repoArg || !["build", "impact"].includes(cmd)) {
    console.error("usage: node brownfield/graph.mjs build <repoDir>\n       node brownfield/graph.mjs impact <repoDir> <file>...");
    process.exit(1);
  }
  const repoDir = path.resolve(repoArg);
  if (cmd === "build") {
    const g = writeGraph(repoDir);
    console.log(`knowledge graph (${g.profile.language}): ${summaryLine(g)}`);
    console.log(`wrote ${path.join(repoDir, ".factory", "knowledge-graph.{json,md,html}")}`);
  } else {
    const g = loadGraph(repoDir) ?? writeGraph(repoDir);
    console.log(describeImpact(impact(g, rest)));
  }
}
