// Stage 2b - GENERATE (AI tier): realistic tasks written by an agent.
// The agent works in a clean checkout of the existing codebase and produces
// the STARTING STATE (by editing application code) plus the task statement.
// The deterministic validator then decides whether the task is kept; an
// invalid task gets one retry with the validator's reasons as feedback.
//
//   node taskmode/generate.mjs --type feature --module src/lib/auth/rbac.ts
//   node taskmode/generate.mjs --type bugfix-ai --seed 3 --count 2
//
// Types:
//   feature    remove a cohesive piece of behaviour; the solver re-implements it
//              from a feature request (user story + acceptance criteria)
//   bugfix-ai  plant a plausible defect a real developer could make; the solver
//              fixes it from a user-facing bug report (no file, line or fix given)
import fs from "node:fs";
import path from "node:path";
import { loadConfig, readJson, worktree, resetWorktree, diff, git, claude, rng, shuffle, TASKMODE, ROOT, writeJson } from "./lib.mjs";
import { taskId, writeBundle, finalizeBundle } from "./bundle.mjs";
import { isSourceFile } from "./profile.mjs";
import { validateTask, referenceResults } from "./validate.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith("--") ? [...a, [v.slice(2), arr[i + 1]]] : a), []));
const type = args.type || "feature";
// --scope large asks for harder tasks: a whole module (or two collaborating
// files) for features, a defect whose symptom shows up away from its cause for bugs.
const scope = args.scope === "large" ? "large" : "normal";
const seed = Number(args.seed ?? 1);
const count = Number(args.count ?? 1);
const cfg = loadConfig();
if (args.out) cfg.tasksDir = path.resolve(args.out);
const model = args.model || cfg.models.generator;
const mined = readJson(cfg.candidatesFile);
const ref = referenceResults(cfg, cfg.validationRuns);

// The factory's own story-writer agent defines how requirements are written;
// the task author reuses that house style for feature requests.
const storyWriter = fs.readFileSync(path.join(ROOT, ".claude", "agents", "story-writer.md"), "utf8")
  .split("## How to Write Stories")[1]?.split("## Output Format")[0]?.trim() ?? "";

const pool = mined.candidates.filter((c) => c.logicLines >= 15 && !/\/polls\//.test(c.module) && !/components\//.test(c.module));
const targets = args.module
  ? [mined.candidates.find((c) => c.module === args.module) ?? die(`unknown module ${args.module}`)]
  : shuffle(pool, rng(seed)).slice(0, count);

const dir = worktree(cfg, "generate");
const summary = [];
for (const target of targets) {
  let feedback = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    resetWorktree(cfg, dir);
    const t0 = Date.now();
    const res = claude(authorPrompt(target, feedback), {
      cwd: dir,
      model,
      tools: ["Read", "Edit", "Write", "Glob", "Grep"],
    });
    const usage = { costUsd: res.total_cost_usd ?? null, turns: res.num_turns ?? null, durationMs: Date.now() - t0, usage: res.usage ?? null };
    if (res.is_error) {
      console.log(`agent error on ${target.module}: ${String(res.result).slice(0, 200)}`);
      summary.push({ module: target.module, attempt, outcome: "agent-error", detail: res.result });
      break;
    }
    const promptFile = path.join(dir, "TASK_PROMPT.md");
    const metaFile = path.join(dir, "TASK_META.json");
    if (!fs.existsSync(promptFile)) {
      feedback = "You did not write TASK_PROMPT.md at the repository root.";
      summary.push({ module: target.module, attempt, outcome: "no-prompt" });
      continue;
    }
    const statement = fs.readFileSync(promptFile, "utf8");
    let meta = {};
    try { meta = JSON.parse(fs.readFileSync(metaFile, "utf8")); } catch { /* optional */ }
    fs.rmSync(promptFile, { force: true });
    fs.rmSync(metaFile, { force: true });
    // Classify the agent's edits by file kind (project profile), not folder name.
    const touched = git(dir, ["diff", "--name-only"]).stdout.split("\n").filter(Boolean);
    const srcTouched = touched.filter((f) => isSourceFile(cfg.profile, f));
    const patch = srcTouched.length ? diff(dir, srcTouched) : "";
    const strayTests = touched.some((f) => !srcTouched.includes(f)) ? "yes" : "";
    if (!patch.trim()) {
      feedback = `You did not change any application code (${cfg.srcPrefixes.filter(Boolean).join(", ") || "source files"}), so there is no starting state.`;
      summary.push({ module: target.module, attempt, outcome: "no-change" });
      continue;
    }

    const id = taskId(scope === "large" ? `${type}-large` : type, target.module, patch);
    const bundleDir = writeBundle(cfg.tasksDir, {
      id,
      basePatch: patch,
      prompt: statement,
      meta: {
        type: type === "bugfix-ai" ? "bugfix" : "feature",
        title: meta.title ?? null,
        summary: meta.summary ?? null,
        generator: { tier: "ai-agent", model, seed, scope, attempt, testEditsDiscarded: Boolean(strayTests.trim()), ...usage },
        source: { repo: cfg.repoName, commit: ref.ref, module: target.module, area: target.area },
        estimatedDifficulty: meta.estimated_difficulty ?? null,
        createdAt: new Date().toISOString(),
      },
    });
    resetWorktree(cfg, dir);
    const v = validateTask(cfg, bundleDir);
    const t = finalizeBundle(bundleDir, v);
    summary.push({ module: target.module, attempt, outcome: v.valid ? "valid" : "invalid", id, reasons: v.reasons, ...usage });
    if (v.valid) {
      console.log(`VALID   ${id}  (${type}, attempt ${attempt}, f2p=${v.failToPass.length}, $${usage.costUsd ?? "?"})`);
      break;
    }
    console.log(`reject  ${id}: ${v.reasons.join("; ")}`);
    fs.rmSync(bundleDir, { recursive: true, force: true });
    feedback = `Your previous attempt was rejected by the validator: ${v.reasons.join("; ")}. Fix exactly that.`;
  }
}
resetWorktree(cfg, dir);
writeJson(path.join(cfg.runsDir, `generate-${type}-seed${seed}-${Date.now()}.json`), { type, seed, model, summary });

function authorPrompt(target, feedback) {
  const common = `You are the TASK AUTHOR in a factory that turns an existing codebase into coding challenges used to evaluate AI coding agents.

Repository (current directory): ${cfg.repoDescription}
Target module: ${target.module}
Tests that exercise it (read them to understand the behaviour - NEVER edit them): ${target.coveringTestFiles.join(", ")}
Product documents you may read for realistic context: .factory/requirements.md, .factory/stories.md, .factory/spec.md

Hard rules:
- Edit ONLY application source files (normally just ${target.module}). Never create, edit or delete any test file.
- Keep every export, function signature, type and interface exactly as it is, so the code still type-checks.
- The change must make at least one of the existing tests fail, and must not break unrelated areas.
- TASK_PROMPT.md must NOT contain code from the original implementation, test names copied verbatim, file line numbers, or the fix.
- When done, also write TASK_META.json: {"title": "...", "summary": "one sentence", "estimated_difficulty": "easy|medium|hard"}.
${feedback ? `\nIMPORTANT - ${feedback}\n` : ""}`;

  const large = scope !== "large" ? "" : type === "bugfix-ai"
    ? `\nSCOPE: LARGE. Make this a HARD bug: the defect must be one whose visible symptom appears away from its cause (for example a wrong value produced here that only misbehaves in a caller), or that only shows on an edge path (expiry boundaries, error handling, empty or missing input). The bug report must describe what a user or operator sees, so the solver has to trace it back through the code. Do not hint at the module.\n`
    : `\nSCOPE: LARGE. Make this a HARD feature: remove the implementation of ALL the exported logic in ${target.module} (every function body), or of one feature that spans ${target.module} and one file it collaborates with. The solver will have to rebuild a whole unit from the requirements alone. The feature request must still give everything needed: behaviour, edge cases, error handling and conventions, as acceptance criteria.\n`;
  if (type === "bugfix-ai") {
    return `${common}${large}
Your job: create a BUG-FIX task.
1. Introduce ONE plausible defect in ${target.module} - the kind of mistake a competent developer makes under time pressure (a wrong condition, a missed edge case, a mishandled null, an off-by-one, a misplaced early return). Prefer a defect that needs reasoning to locate, not a typo.
2. Write TASK_PROMPT.md at the repository root as a realistic bug report filed by a QA engineer or a user: title, environment/context, steps to reproduce, expected result, actual result, impact. Describe SYMPTOMS in product terms. Do not name the file, the function or the fix.
3. End TASK_PROMPT.md with: "Constraints: fix the application code; do not modify tests; keep public signatures unchanged."`;
  }
  return `${common}${large}
Your job: create a FEATURE-IMPLEMENTATION task.
1. Pick ONE cohesive piece of behaviour in ${target.module} (one to three exported functions, or one clearly separable branch of logic) that the tests exercise.
2. Remove its implementation: keep signatures, types and doc comments; replace the body with \`throw new Error("Not implemented")\` (or the minimal typed placeholder needed to compile). Leave the rest of the module working.
3. Write TASK_PROMPT.md at the repository root as a realistic feature request a product engineer would file:
   - Title and a short "Why" (business context, from the product documents).
   - A user story and testable acceptance criteria, in the house style below.
   - "Where": the file and the exported function(s) to implement, with their signatures, and any project conventions to follow (error envelope, logging, etc.).
   - Constraints: implement in application code only; do not modify tests; keep public signatures unchanged.

House style for stories and acceptance criteria (from the factory's story-writer agent):
${storyWriter}`;
}

function die(msg) {
  console.error(msg);
  process.exit(1);
}
