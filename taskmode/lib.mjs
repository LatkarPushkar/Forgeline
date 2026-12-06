// Shared helpers for Task Mode: git worktrees, running the test suite,
// patches, a seeded RNG and headless Claude calls. Zero dependencies.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadProfile } from "./profile.mjs";

export const TASKMODE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(TASKMODE, "..");

export function loadConfig() {
  // One config per codebase: TASKMODE_CONFIG=<file> selects it (paths inside are
  // relative to that file); default taskmode/config.json.
  const file = path.resolve(process.env.TASKMODE_CONFIG || path.join(TASKMODE, "config.json"));
  const base = path.dirname(file);
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  cfg.configFile = file;
  cfg.repoDir = path.resolve(base, cfg.repo);
  cfg.tasksDir = path.resolve(base, cfg.tasksDir || "tasks");
  cfg.runsDir = path.resolve(base, cfg.runsDir || ".runs");
  cfg.candidatesFile = path.resolve(base, cfg.candidates || "candidates.json");
  // The report goes next to its config, so one codebase's report never
  // overwrites another's. The default config keeps the factory's evidence/.
  cfg.evidenceDir = path.resolve(base, cfg.evidenceDir || (process.env.TASKMODE_CONFIG ? "evidence" : "../evidence"));
  cfg.validationRuns = cfg.validationRuns || 3;
  cfg.solverExclude = cfg.solverExclude || [".factory", ".jira", "coverage", ".tf-worktrees", ".git", "node_modules"];
  cfg.models = cfg.models || { generator: "sonnet", solvers: ["haiku", "sonnet"] };
  cfg.featureTargets = cfg.featureTargets || [];
  // Worktrees live INSIDE the source repo so Node resolves its node_modules by
  // walking up - no junctions or symlinks to manage (or to delete by mistake).
  cfg.worktreeRoot = path.join(cfg.repoDir, ".tf-worktrees");
  // The project profile drives everything language-specific (profile.mjs).
  cfg.profile = loadProfile(cfg.repoDir, cfg.profile || null);
  if (!cfg.srcPrefixes?.length) cfg.srcPrefixes = cfg.profile.srcDirs;
  if (!cfg.testPrefixes?.length) cfg.testPrefixes = cfg.profile.testDirs;
  if (!cfg.repoName) cfg.repoName = path.basename(cfg.repoDir);
  if (!cfg.repoDescription) cfg.repoDescription = `${cfg.repoName} (${cfg.profile.language})`;
  return cfg;
}

export function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...opts });
  if (r.error) throw r.error;
  if (opts.check && r.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  }
  return r;
}

export const git = (cwd, args, opts = {}) => sh("git", args, { cwd, ...opts });

export function resolveRef(cfg) {
  return git(cfg.repoDir, ["rev-parse", cfg.ref], { check: true }).stdout.trim();
}

/** Keep .tf-worktrees out of the source repo's status without committing anything. */
function ensureExcluded(cfg) {
  const ex = path.join(cfg.repoDir, ".git", "info", "exclude");
  const cur = fs.existsSync(ex) ? fs.readFileSync(ex, "utf8") : "";
  if (!cur.includes(".tf-worktrees/")) fs.appendFileSync(ex, "\n.tf-worktrees/\n");
}

/** A clean checkout of the reference commit, reused across calls with the same name. */
export function worktree(cfg, name) {
  ensureExcluded(cfg);
  const dir = path.join(cfg.worktreeRoot, name);
  const ref = resolveRef(cfg);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(cfg.worktreeRoot, { recursive: true });
    git(cfg.repoDir, ["worktree", "add", "--detach", "-f", dir, ref], { check: true });
  }
  resetWorktree(cfg, dir);
  return dir;
}

export function resetWorktree(cfg, dir) {
  const ref = resolveRef(cfg);
  git(dir, ["checkout", "-q", "--detach", "-f", ref], { check: true });
  git(dir, ["reset", "-q", "--hard", ref], { check: true });
  git(dir, ["clean", "-q", "-fd"], { check: true });
}

export function dropWorktree(cfg, dir) {
  git(cfg.repoDir, ["worktree", "remove", "--force", dir]);
  git(cfg.repoDir, ["worktree", "prune"]);
}

export function applyPatch(dir, patchFile, { reverse = false } = {}) {
  const args = ["apply", "--whitespace=nowarn"];
  if (reverse) args.push("-R");
  args.push(patchFile);
  return git(dir, args, { check: true });
}

/** Diff of tracked changes in the worktree, restricted to the given paths. */
export function diff(dir, paths = []) {
  return git(dir, ["diff", "--no-color", "--", ...paths.map((p) => p || ".")], { check: true }).stdout;
}

export function changedFiles(patchText) {
  return [...patchText.matchAll(/^diff --git a\/(\S+) b\//gm)].map((m) => m[1]);
}

/**
 * Run the test suite in `dir` and return { byId: Map<testId, status>, failedToRun }.
 * testId = "<repo-relative test file> > <test name>"; status is passed / failed /
 * skipped. The runner comes from the project profile (taskmode/profile.mjs), so
 * nothing here assumes a language:
 *   vitest | jest  - JSON reporter          pytest - JUnit XML
 *   unittest       - bundled JSON runner    go     - `go test -json`
 *   junit          - profile.test.command writing JUnit XML to profile.test.reportPath
 * JS runners use the source repo's node_modules (worktrees live inside the repo).
 */
export function runTests(cfg, dir, files = []) {
  const profile = cfg.profile || loadProfile(cfg.repoDir);
  const runner = profile.test?.runner || "vitest";
  const env = { ...process.env, CI: "1", FORCE_COLOR: "0", PYTHONDONTWRITEBYTECODE: "1" };
  const out = path.join(dir, `.tf-results-${process.pid}.${runner === "pytest" || runner === "junit" ? "xml" : "json"}`);
  if (fs.existsSync(out)) fs.rmSync(out);
  let r;
  if (runner === "vitest" || runner === "jest") {
    const bin = runner === "vitest"
      ? path.join(cfg.repoDir, "node_modules", "vitest", "vitest.mjs")
      : path.join(cfg.repoDir, "node_modules", "jest", "bin", "jest.js");
    const args = runner === "vitest" ? [bin, "run", "--reporter=json", `--outputFile=${out}`, ...files] : [bin, "--json", `--outputFile=${out}`, ...files];
    r = sh(process.execPath, args, { cwd: dir, env });
  } else if (runner === "pytest") {
    r = sh(pythonCmd(), ["-m", "pytest", "-q", "-p", "no:cacheprovider", "-o", "junit_family=xunit1", `--junitxml=${out}`, ...files], { cwd: dir, env });
  } else if (runner === "unittest") {
    const starts = profile.testDirs.map((d) => d.replace(/\/$/, "") || ".").join(",");
    r = sh(pythonCmd(), [path.join(TASKMODE, "runners", "unittest_json.py"), out, starts, ...files], { cwd: dir, env });
  } else if (runner === "go") {
    r = sh("go", ["test", "-json", ...(files.length ? [...new Set(files.map((f) => "./" + path.posix.dirname(f)))] : ["./..."])], { cwd: dir, env });
    fs.writeFileSync(out, r.stdout || "");
  } else {
    if (!profile.test?.command) return { byId: new Map(), failedToRun: true, log: "no test command in the project profile (test.command)" };
    r = sh(profile.test.command, [], { cwd: dir, env, shell: true });
    const report = path.join(dir, profile.test.reportPath || "junit.xml");
    if (fs.existsSync(report)) fs.copyFileSync(report, out);
  }
  if (!fs.existsSync(out) || fs.statSync(out).size === 0) {
    return { byId: new Map(), failedToRun: true, log: ((r?.stdout || "") + (r?.stderr || "")).slice(-4000) };
  }
  const text = fs.readFileSync(out, "utf8");
  fs.rmSync(out);
  const byId = new Map();
  const rel = (p) => path.relative(dir, path.isAbsolute(p) ? p : path.join(dir, p)).split(path.sep).join("/");
  if (runner === "vitest" || runner === "jest") {
    const json = JSON.parse(text);
    for (const file of json.testResults || []) {
      const f = rel(file.name);
      // A file that fails to load (e.g. a syntax error) reports no assertions.
      if (!file.assertionResults?.length && file.status === "failed") byId.set(`${f} > <file failed to load>`, "failed");
      for (const a of file.assertionResults || []) byId.set(`${f} > ${a.fullName}`, a.status === "pending" ? "skipped" : a.status);
    }
  } else if (runner === "unittest") {
    for (const t of JSON.parse(text).tests || []) byId.set(`${t.file} > ${t.name}`, t.status);
  } else if (runner === "go") {
    for (const line of text.split("\n")) {
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (!ev.Test || !["pass", "fail", "skip"].includes(ev.Action)) continue;
      const pkgDir = goPackageDir(dir, ev.Package);
      byId.set(`${pkgDir} > ${ev.Test}`, ev.Action === "pass" ? "passed" : ev.Action === "skip" ? "skipped" : "failed");
    }
  } else {
    for (const tc of parseJUnit(text)) {
      const file = tc.file ? rel(tc.file) : (tc.classname || "unknown").replace(/\./g, "/") + (profile.sourceExtensions?.[0] || "");
      byId.set(`${file} > ${tc.classname ? tc.classname.split(".").pop() + "." : ""}${tc.name}`, tc.status);
    }
  }
  return { byId, failedToRun: false, log: "" };
}

/**
 * The command an AGENT should run, from inside `dir`, to run tests (all, or the
 * given files), plus the Bash permission pattern that allows exactly that tool.
 */
export function testCommandFor(cfg, dir, files = []) {
  const profile = cfg.profile || loadProfile(cfg.repoDir);
  const runner = profile.test?.runner;
  const relBin = (p) => path.relative(dir, path.join(cfg.repoDir, p)).split(path.sep).join("/");
  const f = files.join(" ");
  switch (runner) {
    case "vitest": return { command: `node ${relBin("node_modules/vitest/vitest.mjs")} run ${f}`.trim(), permission: "Bash(node:*)" };
    case "jest": return { command: `node ${relBin("node_modules/jest/bin/jest.js")} ${f}`.trim(), permission: "Bash(node:*)" };
    case "pytest": return { command: `${pythonCmd()} -m pytest -q ${f}`.trim(), permission: `Bash(${pythonCmd()}:*)` };
    case "unittest": {
      const mods = files.map((x) => x.replace(/\.py$/, "").replace(/\//g, ".")).join(" ");
      const start = (profile.testDirs[0] || "").replace(/\/$/, "") || ".";
      return { command: mods ? `${pythonCmd()} -m unittest ${mods}` : `${pythonCmd()} -m unittest discover -s ${start} -t .`, permission: `Bash(${pythonCmd()}:*)` };
    }
    case "go": return { command: files.length ? `go test ${[...new Set(files.map((x) => "./" + path.posix.dirname(x)))].join(" ")}` : "go test ./...", permission: "Bash(go:*)" };
    default: return { command: profile.test?.command || "(see the project's README for how to run its tests)", permission: "Bash" };
  }
}

/**
 * Line coverage per repo-relative source file, from the profile's coverage tool.
 * Returns { tool, files: { "<rel>": pct } } or { tool: "none" } when the project
 * has no coverage tool - the caller records that as NOT MEASURED, never as a pass.
 */
export function coverageFor(cfg, dir) {
  const profile = cfg.profile || loadProfile(cfg.repoDir);
  let tool = profile.coverage?.tool || "none";
  // A Python project with no coverage tool configured still gets measured when
  // coverage.py is installed: "none" should mean "cannot measure", not "chose not to".
  if (tool === "none" && profile.language === "python") {
    try { if (sh(pythonCmd(), ["-m", "coverage", "--version"]).status === 0) tool = "coverage.py"; } catch { /* no Python on PATH */ }
  }
  dir = path.resolve(dir); // tools run with cwd=dir, so every path we hand them must be absolute
  const tmp = path.join(dir, `.tf-cov-${process.pid}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  const env = { ...process.env, CI: "1" };
  // files: line % per source file; lines: covered/missed line numbers per file
  // (what the brownfield gate needs to judge only the lines a change touched);
  // total: line % of the whole measured code base.
  const files = {};
  const lines = {};
  let total = null;
  const relOf = (p) => path.relative(dir, path.isAbsolute(p) ? p : path.join(dir, p)).split(path.sep).join("/");
  const fromCoveragePy = (j) => {
    for (const [k, v] of Object.entries(j.files || {})) {
      const f = relOf(k);
      files[f] = v.summary.percent_covered;
      lines[f] = { covered: v.executed_lines || [], missed: v.missing_lines || [] };
    }
    total = j.totals?.percent_covered ?? null;
  };
  try {
    if (tool === "vitest" || tool === "jest") {
      const bin = tool === "vitest" ? path.join(cfg.repoDir, "node_modules", "vitest", "vitest.mjs") : path.join(cfg.repoDir, "node_modules", "jest", "bin", "jest.js");
      const args = tool === "vitest"
        ? [bin, "run", "--coverage", "--coverage.reporter=json-summary", "--coverage.reporter=json", `--coverage.reportsDirectory=${tmp}`]
        : [bin, "--coverage", "--coverageReporters=json-summary", "--coverageReporters=json", `--coverageDirectory=${tmp}`];
      sh(process.execPath, args, { cwd: dir, env });
      const sum = JSON.parse(fs.readFileSync(path.join(tmp, "coverage-summary.json"), "utf8"));
      for (const [k, v] of Object.entries(sum)) if (k !== "total") files[relOf(k)] = v.lines.pct;
      total = sum.total?.lines?.pct ?? null;
      // Istanbul's per-statement map: a line is covered when any statement starting on it ran.
      const finalFile = path.join(tmp, "coverage-final.json");
      if (fs.existsSync(finalFile)) {
        for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(finalFile, "utf8")))) {
          const hit = new Map();
          for (const [sid, loc] of Object.entries(v.statementMap || {})) {
            const ln = loc.start.line;
            hit.set(ln, (hit.get(ln) || false) || (v.s?.[sid] ?? 0) > 0);
          }
          lines[relOf(k)] = { covered: [...hit].filter(([, h]) => h).map(([l]) => l), missed: [...hit].filter(([, h]) => !h).map(([l]) => l) };
        }
      }
    } else if (tool === "pytest-cov") {
      fs.mkdirSync(tmp, { recursive: true });
      sh(pythonCmd(), ["-m", "pytest", "-q", "-p", "no:cacheprovider", "--cov=.", `--cov-report=json:${path.join(tmp, "cov.json")}`], { cwd: dir, env });
      fromCoveragePy(JSON.parse(fs.readFileSync(path.join(tmp, "cov.json"), "utf8")));
    } else if (tool === "coverage.py") {
      // coverage.py around the project's own runner (unittest or pytest).
      fs.mkdirSync(tmp, { recursive: true });
      const data = path.join(tmp, ".coverage");
      const start = (profile.testDirs[0] || "").replace(/\/$/, "") || ".";
      const runner = profile.test?.runner === "pytest" ? ["-m", "pytest", "-q", "-p", "no:cacheprovider"] : ["-m", "unittest", "discover", "-s", start, "-t", "."];
      const source = profile.srcDirs.filter(Boolean).map((d) => d.replace(/\/$/, "")).join(",") || ".";
      // Measure application code only: never the tests themselves.
      const omit = profile.testDirs.filter(Boolean).map((d) => `${d}*`).join(",");
      sh(pythonCmd(), ["-m", "coverage", "run", `--data-file=${data}`, `--source=${source}`, ...(omit ? [`--omit=${omit}`] : []), ...runner], { cwd: dir, env });
      const r = sh(pythonCmd(), ["-m", "coverage", "json", `--data-file=${data}`, "-o", path.join(tmp, "cov.json")], { cwd: dir, env });
      if (r.status !== 0) throw new Error(`coverage json failed: ${(r.stderr || r.stdout).slice(0, 200)}`);
      fromCoveragePy(JSON.parse(fs.readFileSync(path.join(tmp, "cov.json"), "utf8")));
    } else if (tool === "go") {
      fs.mkdirSync(tmp, { recursive: true });
      const out = path.join(tmp, "c.out");
      sh("go", ["test", `-coverprofile=${out}`, "./..."], { cwd: dir, env });
      const mod = fs.readFileSync(path.join(dir, "go.mod"), "utf8").match(/^module\s+(\S+)/m)?.[1] || "";
      const agg = {};
      const lineHit = {};
      let all = 0, hitAll = 0;
      for (const line of fs.readFileSync(out, "utf8").split("\n").slice(1)) {
        const m = line.match(/^(.+?):(\d+)\.\d+,(\d+)\.\d+ (\d+) (\d+)$/);
        if (!m) continue;
        const f = m[1].startsWith(mod) ? m[1].slice(mod.length).replace(/^\//, "") : m[1];
        const n = Number(m[4]), ran = Number(m[5]) > 0;
        agg[f] = agg[f] || [0, 0];
        agg[f][0] += n; all += n;
        if (ran) { agg[f][1] += n; hitAll += n; }
        lineHit[f] = lineHit[f] || new Map();
        for (let l = Number(m[2]); l <= Number(m[3]); l++) lineHit[f].set(l, (lineHit[f].get(l) || false) || ran);
      }
      for (const [f, [n, hit]] of Object.entries(agg)) files[f] = n ? Math.round((1000 * hit) / n) / 10 : 100;
      for (const [f, m] of Object.entries(lineHit)) lines[f] = { covered: [...m].filter(([, h]) => h).map(([l]) => l), missed: [...m].filter(([, h]) => !h).map(([l]) => l) };
      total = all ? Math.round((1000 * hitAll) / all) / 10 : null;
    } else {
      return { tool: "none" };
    }
  } catch (e) {
    return { tool, error: String(e.message).slice(0, 200) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return { tool, files, lines, total };
}

// Coverage of the code as it was at baseRef, measured in a throwaway worktree:
// the baseline the brownfield gate compares the total against.
export function coverageAt(cfg, repoDir, baseRef) {
  const wt = path.join(repoDir, ".tf-worktrees", `cov-${process.pid}`);
  git(repoDir, ["worktree", "remove", "--force", wt]);
  git(repoDir, ["worktree", "prune"]);
  const added = git(repoDir, ["worktree", "add", "--detach", "-f", wt, baseRef]);
  if (added.status !== 0) return { tool: cfg.profile?.coverage?.tool || "none", error: `could not check out ${baseRef}` };
  try {
    return coverageFor(cfg, wt);
  } finally {
    git(repoDir, ["worktree", "remove", "--force", wt]);
    git(repoDir, ["worktree", "prune"]);
  }
}

export function redCheck(cfg, repoDir, baseRef, testFiles, newTestIds, fromDir = repoDir) {
  const wt = path.join(repoDir, ".tf-worktrees", `red-${process.pid}`);
  git(repoDir, ["worktree", "remove", "--force", wt]);
  git(repoDir, ["worktree", "prune"]);
  const added = git(repoDir, ["worktree", "add", "--detach", "-f", wt, baseRef]);
  if (added.status !== 0) return { error: `could not check out ${baseRef}: ${(added.stderr || "").slice(0, 200)}`, notRed: [] };
  try {
    for (const f of testFiles) {
      const from = path.join(fromDir, f);
      if (!fs.existsSync(from)) continue; // a deleted (superseded) test
      fs.mkdirSync(path.dirname(path.join(wt, f)), { recursive: true });
      fs.copyFileSync(from, path.join(wt, f));
    }
    const r = runTests(cfg, wt);
    if (r.failedToRun) return { error: "suite did not run on the pre-change code", notRed: [] };
    const notRed = newTestIds.filter((t) => r.byId.get(t) === "passed");
    return { checked: newTestIds.length, red: newTestIds.length - notRed.length, notRed };
  } finally {
    git(repoDir, ["worktree", "remove", "--force", wt]);
    git(repoDir, ["worktree", "prune"]);
  }
}

/** Minimal JUnit XML reader: <testcase classname name file> with failure/error/skipped children. */
export function parseJUnit(xml) {
  const out = [];
  const attr = (s, a) => (s.match(new RegExp(`\\b${a}="([^"]*)"`)) || [])[1];
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const head = m[1], body = m[3] || "";
    const status = /<(failure|error)\b/.test(body) ? "failed" : /<skipped\b/.test(body) ? "skipped" : "passed";
    out.push({ classname: attr(head, "classname"), name: (attr(head, "name") || "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"), file: attr(head, "file"), status });
  }
  return out;
}

function pythonCmd() {
  return process.env.FACTORY_PYTHON || (process.platform === "win32" ? "python" : "python3");
}
function goPackageDir(dir, pkg) {
  // Package import path -> repo-relative directory, via go.mod's module line.
  try {
    const mod = fs.readFileSync(path.join(dir, "go.mod"), "utf8").match(/^module\s+(\S+)/m)?.[1];
    if (mod && pkg.startsWith(mod)) return (pkg.slice(mod.length).replace(/^\//, "") + "/").replace(/^\/$/, "");
  } catch { /* fall through */ }
  return pkg + "/";
}

/**
 * The repo-relative test FILES behind a test id. Most runners name the file;
 * Go names the package directory, so expand to its *_test.go files.
 */
export function testFilesOf(dir, testId) {
  const f = testId.split(" > ")[0];
  if (f === "" || f.endsWith("/")) {
    const d = path.join(dir, f);
    try { return fs.readdirSync(d).filter((x) => x.endsWith("_test.go")).map((x) => f + x); } catch { return []; }
  }
  return [f];
}

export const testFileOf = (testId) => testId.split(" > ")[0];

/** mulberry32: small, fast, seedable - the same seed always yields the same tasks. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(arr, rand) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
}

export const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

/**
 * Run headless Claude Code with `prompt` on stdin in `cwd`.
 * Returns the parsed JSON result (result text, cost, usage, turns, duration).
 */
// How to start Claude Code. FACTORY_CLAUDE overrides. On Windows an npm global
// install provides only claude.cmd, which spawn cannot run without a shell (and a
// shell would mangle the tool lists), so run its cli.js with node directly.
let claudeCmd = null;
export function claudeCommand() {
  if (claudeCmd) return claudeCmd;
  // A .js/.mjs file runs with node (a stand-in agent for tests, for example).
  if (process.env.FACTORY_CLAUDE) return (claudeCmd = /\.m?js$/.test(process.env.FACTORY_CLAUDE) ? [process.execPath, [process.env.FACTORY_CLAUDE]] : [process.env.FACTORY_CLAUDE, []]);
  if (process.platform === "win32") {
    const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
    const exe = dirs.map((d) => path.join(d, "claude.exe")).find((p) => fs.existsSync(p));
    if (exe) return (claudeCmd = [exe, []]);
    for (const d of dirs) {
      if (!fs.existsSync(path.join(d, "claude.cmd"))) continue;
      const cli = path.join(d, "node_modules", "@anthropic-ai", "claude-code", "cli.js");
      if (fs.existsSync(cli)) return (claudeCmd = [process.execPath, [cli]]);
    }
  }
  return (claudeCmd = ["claude", []]);
}

export function claude(prompt, { cwd, model, tools, maxBudgetUsd = 3, timeoutMs = 20 * 60 * 1000, agentFile = null }) {
  const args = [
    // Run as one of the Software Factory's own agents: its instruction file
    // (.claude/agents/<name>.md) becomes part of the system prompt.
    ...(agentFile ? ["--append-system-prompt-file", agentFile] : []),
    "-p",
    "--model", model,
    "--output-format", "json",
    "--no-session-persistence",
    "--permission-mode", "acceptEdits",
    "--max-budget-usd", String(maxBudgetUsd),
    "--allowedTools", tools.join(","),
    "--disallowedTools", "WebFetch,WebSearch,Task",
  ];
  const [bin, pre] = claudeCommand();
  const r = sh(bin, [...pre, ...args], { cwd, input: prompt, timeout: timeoutMs });
  let parsed;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    parsed = { is_error: true, result: `unparseable output: ${(r.stdout || r.stderr || "").slice(0, 500)}` };
  }
  return parsed;
}
