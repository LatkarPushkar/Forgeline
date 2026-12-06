// Stage 4 - EVALUATE: hand each task to an AI coding agent and score it.
//
// The solver gets a SANDBOX outside every repository: the starting state of
// the code with the hidden tests, the git history, review diffs and factory
// documents removed (any of those could leak the reference solution). It may
// read and edit files only. Its edits to application code are copied into a clean
// checkout with the hidden tests restored, and the full suite decides:
//   RESOLVED = every FAIL_TO_PASS test passes AND no PASS_TO_PASS test breaks.
//
//   node taskmode/solve.mjs --model haiku [--task <id>] [--oracle]
//   --oracle applies reference.patch instead of calling a model (harness self-check)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isSourceFile } from "./profile.mjs";
import {
  loadConfig, readJson, writeJson, worktree, resetWorktree, applyPatch, runTests, git, claude, resolveRef,
} from "./lib.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith("--") ? [...a, [v.slice(2), arr[i + 1]?.startsWith("--") ? true : arr[i + 1] ?? true]] : a), []));
const cfg = loadConfig();
const oracle = Boolean(args.oracle);
const model = oracle ? "oracle" : args.model || cfg.models.solvers[0];
const ids = args.task
  ? [args.task]
  : fs.readdirSync(cfg.tasksDir).filter((d) => fs.existsSync(path.join(cfg.tasksDir, d, "task.json")));

const evalDir = worktree(cfg, "solve-eval");
const results = [];
for (const id of ids) {
  const taskDir = path.join(cfg.tasksDir, id);
  const task = readJson(path.join(taskDir, "task.json"));
  if (task.status !== "valid") continue;
  if (args["skip-done"] && fs.existsSync(path.join(taskDir, "solutions", `${model}.json`))) continue;
  const t0 = Date.now();

  // 1. Starting state in the evaluation checkout; snapshot it in the index.
  // Classic tasks: base.patch breaks or removes code. New-feature tasks
  // ("additive"): the starting state is today's code plus the hidden tests.
  resetWorktree(cfg, evalDir);
  applyPatch(evalDir, path.join(taskDir, task.layout === "additive" ? "tests.patch" : "base.patch"));
  git(evalDir, ["add", "-A"], { check: true });

  let agent = null;
  if (oracle) {
    applyPatch(evalDir, path.join(taskDir, "reference.patch"));
  } else {
    // 2. Sandbox: starting state minus hidden tests and anything that leaks.
    const sandbox = path.join(os.tmpdir(), "task-factory-solve", `${id}--${model}`);
    fs.rmSync(sandbox, { recursive: true, force: true });
    fs.mkdirSync(sandbox, { recursive: true });
    exportTree(evalDir, sandbox, [...cfg.solverExclude, ...task.hidden_test_files]);

    agent = claude(solverPrompt(task, fs.readFileSync(path.join(taskDir, "PROMPT.md"), "utf8")), {
      cwd: sandbox,
      model,
      tools: ["Read", "Edit", "Write", "Glob", "Grep"],
    });

    // 3. Bring back ONLY application-code edits (test edits are ignored).
    //    "Application code" = source files under the profile's srcDirs.
    const isApp = (relPath) => isSourceFile(cfg.profile, relPath);
    for (const f of listFiles(sandbox)) {
      const relPath = path.relative(sandbox, f).split(path.sep).join("/");
      if (!isApp(relPath)) continue;
      const dest = path.join(evalDir, relPath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(f, dest);
    }
    // Source files the solver deleted are deleted here too.
    for (const relPath of git(evalDir, ["ls-files"]).stdout.split("\n").filter(Boolean)) {
      if (isApp(relPath) && !fs.existsSync(path.join(sandbox, relPath))) fs.rmSync(path.join(evalDir, relPath), { force: true });
    }
  }

  // 4. Score with the full suite (hidden tests are present in this checkout).
  const solverPatch = git(evalDir, ["diff", "--no-color", "--", ...cfg.srcPrefixes.map((p) => p || ".")]).stdout;
  const run = runTests(cfg, evalDir);
  const f2pPassed = task.fail_to_pass.filter((id) => run.byId.get(id) === "passed");
  const p2pBroken = [...run.byId].filter(([tid, s]) => s !== "passed" && !task.fail_to_pass.includes(tid)).map(([tid]) => tid);
  const resolved = !run.failedToRun && f2pPassed.length === task.fail_to_pass.length && p2pBroken.length === 0;

  const result = {
    task: id,
    model,
    resolved,
    failToPass: { passed: f2pPassed.length, total: task.fail_to_pass.length },
    passToPassBroken: p2pBroken.length,
    suiteRan: !run.failedToRun,
    patchLines: solverPatch.split("\n").filter((l) => /^[+-](?![+-])/.test(l)).length,
    agent: agent && {
      error: agent.is_error ? String(agent.result).slice(0, 300) : null,
      costUsd: agent.total_cost_usd ?? null,
      turns: agent.num_turns ?? null,
      outputTokens: agent.usage?.output_tokens ?? null,
      inputTokens: (agent.usage?.input_tokens ?? 0) + (agent.usage?.cache_read_input_tokens ?? 0) + (agent.usage?.cache_creation_input_tokens ?? 0),
    },
    durationMs: Date.now() - t0,
    commit: resolveRef(cfg),
    solvedAt: new Date().toISOString(),
  };
  const outDir = path.join(taskDir, "solutions");
  fs.mkdirSync(outDir, { recursive: true });
  writeJson(path.join(outDir, `${model}.json`), result);
  fs.writeFileSync(path.join(outDir, `${model}.patch`), solverPatch);
  results.push(result);
  console.log(`${resolved ? "RESOLVED" : "failed  "}  ${model}  ${id}  f2p ${f2pPassed.length}/${task.fail_to_pass.length}  p2p-broken ${p2pBroken.length}${result.agent?.error ? "  agent error: " + result.agent.error : ""}`);
}
resetWorktree(cfg, evalDir);
const n = results.length;
const ok = results.filter((r) => r.resolved).length;
console.log(`${model}: resolved ${ok}/${n}${n ? ` (${Math.round((100 * ok) / n)}%)` : ""}`);

function exportTree(src, dest, exclude) {
  const tracked = git(src, ["ls-files", "-z", "--cached"]).stdout.split("\0").filter(Boolean);
  for (const relPath of tracked) {
    if (exclude.some((e) => relPath === e || relPath.startsWith(e.replace(/\/?$/, "/")))) continue;
    const from = path.join(src, relPath);
    if (!fs.existsSync(from)) continue; // deleted in the starting state
    const to = path.join(dest, relPath);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
}

function listFiles(d) {
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? listFiles(path.join(d, e.name)) : [path.join(d, e.name)],
  );
}

function solverPrompt(task, statement) {
  const where = cfg.srcPrefixes.filter(Boolean).join(", ") || "the project's source files";
  return `You are a software engineer working in the repository in the current directory (${cfg.profile.language}).
Complete the task below by editing the code. You can read and edit files, but you cannot run commands or tests, so reason carefully and check your change by reading the surrounding code and the existing tests.
Change application code only (${where}), never tests. When you are finished, reply with a one-paragraph summary of your change.

---
${statement}`;
}
