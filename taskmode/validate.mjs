// Stage 3 - VALIDATE: the gate that makes a task trustworthy. Deterministic,
// no AI involved. A task is VALID only if, across N independent runs:
//   - the reference (the original code) passes the whole suite every time;
//   - the starting state (reference + base.patch) fails at least one test, the
//     SAME tests every run (no flakiness), and nothing fails to even load;
//   - those failing tests (FAIL_TO_PASS) pass on the reference, and every other
//     test passes in both states (PASS_TO_PASS) - the task is scoped;
//   - base.patch touches application code only, never tests;
//   - the prompt does not leak the solution (no removed reference line in it).
//
//   node taskmode/validate.mjs <taskDir|all> [--runs 3]
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { finalizeBundle } from "./bundle.mjs";
import {
  loadConfig, worktree, resetWorktree, applyPatch, runTests, changedFiles, git,
  testFileOf, testFilesOf, writeJson, readJson, resolveRef,
} from "./lib.mjs";

/** Reference results, run N times once per commit and cached. */
export function referenceResults(cfg, runs) {
  const ref = resolveRef(cfg);
  const cache = path.join(cfg.runsDir, `reference-${ref.slice(0, 12)}-x${runs}.json`);
  if (fs.existsSync(cache)) return readJson(cache);
  const dir = worktree(cfg, "validate");
  const all = [];
  for (let i = 0; i < runs; i++) {
    const r = runTests(cfg, dir);
    if (r.failedToRun) throw new Error("reference suite failed to run:\n" + r.log);
    all.push(Object.fromEntries(r.byId));
  }
  const ids = Object.keys(all[0]);
  const stable = all.every((run) => Object.keys(run).length === ids.length && ids.every((id) => run[id] === "passed"));
  const out = { ref, runs, tests: ids.length, allPassingEveryRun: stable, ids };
  writeJson(cache, out);
  return out;
}

/**
 * NEW-FEATURE tasks ("additive" layout): the starting state is today's code
 * plus the hidden tests (tests.patch); the reference adds the implementation
 * (reference.patch). Same guarantees as the classic gate, over N runs each:
 * reference fully green, the new tests fail on the starting state and pass on
 * the reference, every pre-existing test passes in both, no flakiness, and
 * patches stay in their lane (tests.patch = tests only, reference.patch = src only).
 */
/**
 * A line that declares the public interface (which the requirements must be able
 * to name) rather than implementing behaviour: signatures, type declarations,
 * fields with literal defaults, type aliases - in TS/JS, Python, Go, Java, C#.
 */
export function isDeclaration(l) {
  return (
    /^export\s+(async\s+)?(function|interface|type|const|class|enum)\b/.test(l) ||
    /^[\w?]+\??:\s*[^=;]+;?$/.test(l) ||                                                    // TS field / Python annotation
    /^[A-Za-z_]\w*\s*:\s*[^=]+=\s*(None|True|False|null|undefined|-?\d+(\.\d+)?|""|''|\[\]|\{\}|\(\))\s*,?$/.test(l) || // field = literal default
    /^(async\s+)?def\s+\w+\s*\(.*\)\s*(->\s*[^:]+)?:\s*$/.test(l) ||                        // Python signature
    /^class\s+\w+(\s*\(.*\))?\s*:\s*$/.test(l) ||                                          // Python class
    /^[A-Z]\w*\s*=\s*(Union|Optional|Literal|TypeVar|typing\.|tuple|list|dict|set)\b.*$/.test(l) || // Python type alias
    /^func\s+(\([^)]*\)\s*)?\w+\s*\(.*\)\s*[^{]*\{?\s*$/.test(l) ||                        // Go signature
    /^type\s+\w+\s+(struct|interface)\s*\{?\s*$/.test(l) ||                                // Go type
    /^(public|protected|private|internal)\s+[\w<>\[\],\s]+\s+\w+\s*\(.*\)\s*(throws\s+[\w.,\s]+)?\{?\s*$/.test(l) // Java/C# signature
  );
}

export function validateAdditiveTask(cfg, taskDir, { runs = cfg.validationRuns } = {}) {
  const t0 = Date.now();
  const reasons = [];
  const testsPatch = path.join(taskDir, "tests.patch");
  const refPatch = path.join(taskDir, "reference.patch");
  const prompt = fs.existsSync(path.join(taskDir, "PROMPT.md")) ? fs.readFileSync(path.join(taskDir, "PROMPT.md"), "utf8") : "";
  const tp = fs.existsSync(testsPatch) ? fs.readFileSync(testsPatch, "utf8") : "";
  const rp = fs.existsSync(refPatch) ? fs.readFileSync(refPatch, "utf8") : "";
  const testFiles = changedFiles(tp);
  const srcFiles = changedFiles(rp);
  if (!testFiles.length) reasons.push("tests.patch adds no tests");
  if (!srcFiles.length) reasons.push("reference.patch implements nothing");
  if (testFiles.some((f) => !cfg.testPrefixes.some((p) => f.startsWith(p)))) reasons.push("tests.patch touches files outside tests/");
  if (srcFiles.some((f) => !cfg.srcPrefixes.some((p) => f.startsWith(p)) || cfg.testPrefixes.some((p) => f.startsWith(p)))) reasons.push("reference.patch touches files outside application code");
  if (!prompt.trim()) reasons.push("PROMPT.md is missing or empty");
  // Leak check: no implementation line may appear in the statement. Declaration
  // lines (the public interface the requirements must name) are allowed.
  const implLines = rp.split("\n")
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
    .map((l) => l.slice(1).trim())
    .filter((l) => l.length >= 25 && !/^([\/*#]|"""|''')/.test(l) && !isDeclaration(l));
  const leaked = implLines.filter((l) => prompt.includes(l));
  if (leaked.length) reasons.push(`PROMPT.md leaks ${leaked.length} line(s) of the reference implementation`);

  const dir = worktree(cfg, "validate");
  const runState = (patches) => {
    resetWorktree(cfg, dir);
    for (const p of patches) applyPatch(dir, p);
    const out = [];
    for (let i = 0; i < runs; i++) {
      const r = runTests(cfg, dir);
      if (r.failedToRun) return null;
      out.push(r.byId);
    }
    return out;
  };
  let baseRuns = null;
  let refRuns = null;
  try {
    baseRuns = runState([testsPatch]);
    refRuns = runState([testsPatch, refPatch]);
  } catch {
    reasons.push("tests.patch or reference.patch does not apply to the source commit");
  }
  resetWorktree(cfg, dir);
  const base = referenceResults(cfg, runs); // the untouched commit: the regression baseline
  let f2p = [], p2p = [], flaky = [];
  if (baseRuns && refRuns) {
    // The REFERENCE defines the test ids: every test must exist and pass there.
    // On the starting state a new test may be absent because its whole file
    // fails to import (Python: `from mod import missing_name`) - that is a
    // failure of the new test, which is exactly what fail-to-pass requires.
    const loadFailOnBase = new Set();
    for (const r of baseRuns) for (const [id, st] of r) if (id.endsWith("<file failed to load>") && st === "failed") loadFailOnBase.add(id.split(" > ")[0]);
    const ids = new Set();
    for (const r of refRuns) for (const id of r.keys()) ids.add(id);
    for (const r of baseRuns) for (const id of r.keys()) if (!(id.endsWith("<file failed to load>") && loadFailOnBase.has(id.split(" > ")[0]))) ids.add(id);
    for (const id of ids) {
      const b = baseRuns.map((r) => r.get(id) ?? "missing");
      const f = refRuns.map((r) => r.get(id) ?? "missing");
      const bFail = b.every((s) => s !== "passed"), bPass = b.every((s) => s === "passed");
      const fPass = f.every((s) => s === "passed"), fFail = f.every((s) => s !== "passed");
      if ((!bFail && !bPass) || (!fPass && !fFail)) { flaky.push(id); continue; }
      if (!fPass) { reasons.push(`reference fails ${id}`); continue; }
      if (bFail) f2p.push(id); else p2p.push(id);
    }
    f2p.sort();
    const brokeOld = f2p.filter((id) => base.ids.includes(id));
    if (brokeOld.length) reasons.push(`${brokeOld.length} pre-existing test(s) fail on the starting state`);
    if (flaky.length) reasons.push(`${flaky.length} test(s) are flaky`);
    if (!f2p.length) reasons.push("no new test fails on the starting state (the tests cannot detect the missing feature)");
    if (f2p.some((id) => id.endsWith("<file failed to load>"))) reasons.push("a test file fails to load even with the reference implementation");
    const loadFailOld = [...loadFailOnBase].filter((f) => base.ids.some((id) => id.startsWith(f + " > ")));
    if (loadFailOld.length) reasons.push(`pre-existing test file(s) fail to load on the starting state: ${loadFailOld.join(", ")}`);
    const missingOld = base.ids.filter((id) => !p2p.includes(id) && !f2p.includes(id));
    if (missingOld.length) reasons.push(`${missingOld.length} pre-existing test(s) no longer ran`);
  } else if (!reasons.length) {
    reasons.push("suite failed to run");
  }
  const result = {
    valid: reasons.length === 0,
    layout: "additive",
    reasons: [...new Set(reasons)].slice(0, 20),
    runs,
    reference: { commit: base.ref, preExistingTests: base.tests },
    failToPass: f2p,
    passToPassCount: p2p.length,
    flaky,
    hiddenTestFiles: [...new Set(f2p.flatMap((id) => testFilesOf(dir, id)))].sort(),
    changedFiles: [...testFiles, ...srcFiles],
    validatedAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
  };
  writeJson(path.join(taskDir, "validation.json"), result);
  return result;
}

export function validateTask(cfg, taskDir, { runs = cfg.validationRuns, maxFailShare } = {}) {
  const metaFile = path.join(taskDir, "task.json");
  if (fs.existsSync(metaFile) && readJson(metaFile).layout === "additive") return validateAdditiveTask(cfg, taskDir, { runs });
  const t0 = Date.now();
  // One policy for every caller: a feature task may fail up to 35% of the suite
  // (it removes a whole behaviour), a bug-fix task at most 25%.
  if (maxFailShare === undefined) {
    const meta = fs.existsSync(path.join(taskDir, "task.json")) ? readJson(path.join(taskDir, "task.json")) : {};
    maxFailShare = meta.type === "feature" ? 0.35 : 0.25;
  }
  const reasons = [];
  const patchFile = path.join(taskDir, "base.patch");
  const promptFile = path.join(taskDir, "PROMPT.md");
  const patch = fs.readFileSync(patchFile, "utf8");
  const prompt = fs.existsSync(promptFile) ? fs.readFileSync(promptFile, "utf8") : "";

  // Static checks.
  const files = changedFiles(patch);
  if (!files.length) reasons.push("base.patch changes nothing");
  const offLimits = files.filter((f) => !cfg.srcPrefixes.some((p) => f.startsWith(p)) || cfg.testPrefixes.some((p) => f.startsWith(p)));
  if (offLimits.length) reasons.push(`base.patch touches files outside application code: ${offLimits.join(", ")}`);
  if (!prompt.trim()) reasons.push("PROMPT.md is missing or empty");
  const removed = patch
    .split("\n")
    .filter((l) => l.startsWith("-") && !l.startsWith("---"))
    .map((l) => l.slice(1).trim())
    .filter((l) => l.length >= 25 && !/^[\/*]/.test(l));
  const leaked = removed.filter((l) => prompt.includes(l));
  if (leaked.length) reasons.push(`PROMPT.md leaks ${leaked.length} line(s) of the reference solution`);

  const ref = referenceResults(cfg, runs);
  if (!ref.allPassingEveryRun) reasons.push("reference suite is not green on every run");

  // Dynamic checks: N runs of the starting state.
  const dir = worktree(cfg, "validate");
  const baseRuns = [];
  let applied = true;
  try {
    applyPatch(dir, patchFile);
  } catch (e) {
    applied = false;
    reasons.push("base.patch does not apply to the reference commit");
  }
  if (applied) {
    // The reference patch must take the starting state back to the reference exactly.
    const refPatch = path.join(taskDir, "reference.patch");
    if (!fs.existsSync(refPatch)) reasons.push("reference.patch is missing");
    else {
      try {
        applyPatch(dir, refPatch);
        if (git(dir, ["status", "--porcelain", "--untracked-files=no"]).stdout.trim()) {
          reasons.push("reference.patch does not restore the reference exactly");
        }
        applyPatch(dir, refPatch, { reverse: true });
      } catch {
        reasons.push("reference.patch does not apply to the starting state");
        resetWorktree(cfg, dir);
        applyPatch(dir, patchFile);
      }
    }
    for (let i = 0; i < runs; i++) {
      const r = runTests(cfg, dir);
      if (r.failedToRun) {
        reasons.push("suite failed to run on the starting state");
        break;
      }
      baseRuns.push(r.byId);
    }
  }
  resetWorktree(cfg, dir);

  let f2p = [];
  let p2p = [];
  let flaky = [];
  if (baseRuns.length === runs) {
    const ids = new Set(ref.ids);
    for (const run of baseRuns) for (const id of run.keys()) ids.add(id);
    for (const id of ids) {
      const statuses = baseRuns.map((r) => r.get(id) ?? "missing");
      const allFail = statuses.every((s) => s !== "passed");
      const allPass = statuses.every((s) => s === "passed");
      if (!allFail && !allPass) flaky.push(id);
      else if (allFail && ref.ids.includes(id)) f2p.push(id);
      else if (allFail) f2p.push(id); // e.g. "<file failed to load>" - rejected below
      else p2p.push(id);
    }
    f2p.sort();
    if (flaky.length) reasons.push(`${flaky.length} test(s) are flaky on the starting state`);
    if (!f2p.length) reasons.push("no test fails on the starting state (the change is not observable)");
    if (f2p.some((id) => id.endsWith("<file failed to load>"))) reasons.push("a test file fails to load (syntax/import break, not a real task)");
    if (f2p.length > Math.max(3, Math.floor(ref.tests * maxFailShare))) {
      reasons.push(`${f2p.length} tests fail - too broad to be one task (limit ${Math.floor(ref.tests * maxFailShare)})`);
    }
    const notOnRef = f2p.filter((id) => !id.endsWith("<file failed to load>") && !ref.ids.includes(id));
    if (notOnRef.length) reasons.push(`${notOnRef.length} failing test(s) do not exist on the reference`);
  }

  const result = {
    valid: reasons.length === 0,
    reasons,
    runs,
    reference: { commit: ref.ref, tests: ref.tests, greenEveryRun: ref.allPassingEveryRun },
    failToPass: f2p,
    passToPassCount: p2p.length,
    flaky,
    hiddenTestFiles: [...new Set(f2p.flatMap((id) => testFilesOf(dir, id)))].sort(),
    changedFiles: files,
    validatedAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
  };
  writeJson(path.join(taskDir, "validation.json"), result);
  return result;
}

// CLI
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const cfg = loadConfig();
  const arg = process.argv[2];
  const runsIdx = process.argv.indexOf("--runs");
  const runs = runsIdx > 0 ? Number(process.argv[runsIdx + 1]) : cfg.validationRuns;
  const dirs = arg === "all"
    ? fs.readdirSync(cfg.tasksDir).map((d) => path.join(cfg.tasksDir, d)).filter((d) => fs.existsSync(path.join(d, "task.json")))
    : [path.resolve(arg)];
  let ok = 0;
  for (const d of dirs) {
    const r = validateTask(cfg, d, { runs });
    finalizeBundle(d, r);
    ok += r.valid ? 1 : 0;
    console.log(`${r.valid ? "VALID  " : "INVALID"} ${path.basename(d)}  f2p=${r.failToPass.length} p2p=${r.passToPassCount} runs=${runs}${r.valid ? "" : "  - " + r.reasons.join("; ")}`);
  }
  console.log(`${ok}/${dirs.length} valid`);
}
