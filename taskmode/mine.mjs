// Stage 1 - MINE: find the parts of the existing codebase that can carry a
// validated task. A candidate is a source module with real logic that the
// existing test suite exercises, so a change to it is observable by tests.
// Language-aware through the project profile (profile.mjs): it follows imports
// for TypeScript/JavaScript and Python, packages for Go, and file names otherwise.
//
//   node taskmode/mine.mjs            -> taskmode/candidates.json
import fs from "node:fs";
import path from "node:path";
import { loadConfig, resolveRef, worktree, runTests, writeJson, TASKMODE } from "./lib.mjs";
import { isTestFile, isSourceFile } from "./profile.mjs";

const cfg = loadConfig();
const profile = cfg.profile;
const dir = worktree(cfg, "mine");
const all = walk(dir).map(rel);
const testFiles = all.filter((f) => isTestFile(profile, f));
const sourceFiles = new Set(all.filter((f) => isSourceFile(profile, f)));
if (!testFiles.length) throw new Error(`no test files found for profile ${JSON.stringify({ testDirs: profile.testDirs, pattern: profile.testFilePattern })}`);

// 1. Which test files exercise which source modules.
const importsOf = new Map();
for (const tf of testFiles) importsOf.set(tf, [...modulesUsedBy(tf)].filter((m) => sourceFiles.has(m)));

// 2. How many tests each test file holds (from a real run, not a regex guess).
const baseline = runTests(cfg, dir);
if (baseline.failedToRun) throw new Error("baseline suite did not run:\n" + baseline.log);
const failing = [...baseline.byId].filter(([, s]) => s === "failed");
if (failing.length) throw new Error(`baseline is not green: ${failing.length} failing tests (${failing.slice(0, 5).map(([id]) => id).join("; ")})`);
const testsPerFile = new Map();
for (const id of baseline.byId.keys()) {
  const f = id.split(" > ")[0];
  testsPerFile.set(f, (testsPerFile.get(f) || 0) + 1);
}

// 3. Invert into candidates: module -> covering test files + logic size.
const byModule = new Map();
for (const [tf, mods] of importsOf) for (const m of mods) {
  if (!byModule.has(m)) byModule.set(m, new Set());
  byModule.get(m).add(tf);
}
const comment = profile.family === "python" ? /^\s*(#|"""|''')/ : /^\s*(\/\/|\*|\/\*)/;
const candidates = [];
for (const [mod, tfs] of byModule) {
  const code = fs.readFileSync(path.join(dir, mod), "utf8");
  const logicLines = code.split("\n").filter((l) => l.trim() && !comment.test(l) && !/^\s*(import\s|from\s+\S+\s+import\s|export\s+\*|export\s+type\s|package\s)/.test(l)).length;
  const tests = [...tfs].reduce((n, f) => n + (testsPerFile.get(f) || 0), 0);
  if (logicLines < 8 || tests < 2) continue;
  candidates.push({ module: mod, area: areaOf(mod), logicLines, coveringTestFiles: [...tfs].sort(), coveringTests: tests });
}
candidates.sort((a, b) => b.coveringTests - a.coveringTests || a.module.localeCompare(b.module));

writeJson(cfg.candidatesFile, {
  repo: cfg.repoName,
  ref: resolveRef(cfg),
  profile: { language: profile.language, runner: profile.test.runner, srcDirs: profile.srcDirs, testDirs: profile.testDirs },
  baselineTests: baseline.byId.size,
  minedAt: new Date().toISOString(),
  candidates,
});
console.log(`${profile.language}/${profile.test.runner}: baseline ${baseline.byId.size} tests green; ${candidates.length} candidate modules`);
for (const c of candidates) console.log(`  ${String(c.coveringTests).padStart(3)} tests  ${c.logicLines} loc  ${c.module}`);

// ---------------------------------------------------------------------------
function modulesUsedBy(tf) {
  const src = fs.readFileSync(path.join(dir, tf), "utf8");
  const found = new Set();
  const fromDir = path.posix.dirname(tf);
  if (profile.family === "python") {
    for (const m of src.matchAll(/^\s*(?:from\s+(\.*[\w.]*)\s+import\s+([\w*, ()]+)|import\s+([\w.]+))/gm)) {
      const mod = m[1] ?? m[3];
      const names = (m[2] || "").replace(/[()]/g, "").split(",").map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
      const base = resolvePythonModule(mod, fromDir);
      for (const b of base) {
        addIfFile(found, `${b}.py`) || addIfFile(found, `${b}/__init__.py`);
        for (const n of names) addIfFile(found, `${b}/${n}.py`);
      }
    }
  } else if (profile.language === "go") {
    for (const f of sourceFiles) if (path.posix.dirname(f) === fromDir) found.add(f);
  } else {
    for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm)) {
      const spec = m[1];
      let target = null;
      for (const [alias, to] of Object.entries(profile.aliases || {})) if (spec.startsWith(alias)) target = to + spec.slice(alias.length);
      if (!target && spec.startsWith(".")) target = path.posix.normalize(path.posix.join(fromDir, spec));
      if (!target) continue;
      for (const ext of ["", ...profile.sourceExtensions, ...profile.sourceExtensions.map((e) => `/index${e}`)]) if (addIfFile(found, target + ext)) break;
    }
  }
  if (!found.size) {
    // Fallback: test_cart.py / cart_test.go / cart.test.ts -> cart.*
    const stem = path.posix.basename(tf).replace(/^test_/, "").replace(/(_test|\.test|\.spec)?\.[^.]+$/, "").replace(/\.(test|spec)$/, "");
    for (const f of sourceFiles) if (path.posix.basename(f).replace(/\.[^.]+$/, "") === stem) found.add(f);
  }
  return found;
}
function resolvePythonModule(mod, fromDir) {
  if (mod.startsWith(".")) {
    const ups = mod.match(/^\.+/)[0].length;
    let base = fromDir;
    for (let i = 1; i < ups; i++) base = path.posix.dirname(base);
    const rest = mod.slice(ups).replace(/\./g, "/");
    return [path.posix.join(base, rest)];
  }
  const p = mod.replace(/\./g, "/");
  return [p, ...profile.srcDirs.filter(Boolean).map((d) => d + p)];
}
function addIfFile(set, relPath) {
  const p = relPath.replace(/^\.\//, "");
  if (sourceFiles.has(p)) { set.add(p); return true; }
  return false;
}
function walk(d) {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return /^(node_modules|\.git|\.tf-worktrees|\.factory|dist|build|coverage|__pycache__|\.venv|venv|\.next)$/.test(e.name) ? [] : walk(path.join(d, e.name));
    return [path.join(d, e.name)];
  });
}
function rel(p) {
  return path.relative(dir, p).split(path.sep).join("/");
}
function areaOf(mod) {
  const m = mod.match(/^(?:src\/)?(?:lib|app\/api|components|pkg|internal)\/([^/]+)/);
  if (m) return m[1];
  // package/module.py -> "module"; a/b/module.py -> "b"; module.ts -> "module"
  const parts = mod.replace(/^src\//, "").split("/");
  return (parts.length <= 2 ? parts[parts.length - 1] : parts[parts.length - 2]).replace(/\.[^.]+$/, "");
}
