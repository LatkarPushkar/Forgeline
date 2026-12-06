// Stage 2c - GENERATE (factory-agent tier): NEW-FEATURE tasks, built by the
// Software Factory's own agents on an existing (brownfield) codebase.
//
// This is the challenge's own example ("ask a shopping app to add discount
// codes: generate the requirements, implement the feature, test it"):
//
//   story-writer agent  -> the requirements (user story + acceptance criteria)
//   developer agent     -> the reference implementation + unit tests
//   reviewer agent      -> MODE: TEST AUDIT (tests must be able to fail) + code review
//                          CHANGES_REQUESTED -> one developer fix round, re-review
//   validator (no AI)   -> new tests fail on today's code, pass with the
//                          implementation, every pre-existing test still passes
//
// The task bundle ("additive" layout): PROMPT.md (requirements + interface),
// tests.patch (the hidden tests), reference.patch (the implementation).
//
//   node taskmode/newfeature.mjs --target csv-export
//   node taskmode/newfeature.mjs --all
import fs from "node:fs";
import path from "node:path";
import { loadConfig, worktree, resetWorktree, git, claude, readJson, writeJson, ROOT, testCommandFor } from "./lib.mjs";
import { taskId, finalizeBundle } from "./bundle.mjs";
import { isTestFile, isSourceFile } from "./profile.mjs";
import { validateAdditiveTask, referenceResults } from "./validate.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith("--") ? [...a, [v.slice(2), arr[i + 1]?.startsWith("--") ? true : arr[i + 1] ?? true]] : a), []));
const cfg = loadConfig();
if (args.out) cfg.tasksDir = path.resolve(args.out);
const targets = cfg.featureTargets.filter((t) => args.all || t.id === args.target);
if (!targets.length) {
  console.error(`no target; use --all or --target <${cfg.featureTargets.map((t) => t.id).join("|")}>`);
  process.exit(1);
}
const agent = (name) => path.join(ROOT, ".claude", "agents", `${name}.md`);
const modelOf = (name) => fs.readFileSync(agent(name), "utf8").match(/^model:\s*(\S+)/m)?.[1] ?? "sonnet";
const ref = referenceResults(cfg, cfg.validationRuns);
const dir = worktree(cfg, "newfeature");
// The project's own test runner, whatever the language (profile.mjs).
const testAll = testCommandFor(cfg, dir);
const testOne = (f) => testCommandFor(cfg, dir, [f]).command;
const lang = cfg.profile.language;
const read = (rel) => fs.readFileSync(path.join(dir, rel), "utf8");
const section = (text, startRe, stopRe) => {
  const i = text.search(startRe);
  if (i < 0) return "";
  const rest = text.slice(i);
  const j = rest.slice(1).search(stopRe);
  return j < 0 ? rest : rest.slice(0, j + 1);
};

const log = [];
for (const target of targets) {
  resetWorktree(cfg, dir);
  const usage = [];
  const run = (name, prompt, tools, extra = {}) => {
    const t0 = Date.now();
    const res = claude(prompt, { cwd: dir, model: modelOf(name), tools, agentFile: agent(name), ...extra });
    usage.push({ agent: name, model: modelOf(name), costUsd: res.total_cost_usd ?? null, turns: res.num_turns ?? null, durationMs: Date.now() - t0, error: res.is_error ? String(res.result).slice(0, 200) : null });
    if (res.is_error) throw new Error(`${name} failed: ${String(res.result).slice(0, 300)}`);
    return String(res.result ?? "");
  };

  try {
    // Source material the factory itself wrote for this codebase.
    // Factory-built projects have stories.md; adopted (brownfield) projects have
    // the analyst's reconstructed requirements.md. Use whichever exists.
    const has = (rel) => fs.existsSync(path.join(dir, rel));
    const spec = has(".factory/spec.md") ? read(".factory/spec.md") : "";
    let storyText = "";
    if (has(".factory/stories.md") && target.stories?.length) {
      const stories = read(".factory/stories.md");
      storyText = target.stories.map((s) => section(stories, new RegExp(`### Story ${s}:`), /\n### Story \d+:|\n## /)).join("\n");
    } else if (has(".factory/requirements.md")) {
      storyText = read(".factory/requirements.md").slice(0, 12000);
    }
    if (target.context) storyText = `${target.context}\n\n${storyText}`;
    const specText = (target.spec && section(spec, new RegExp(`### ${target.spec}\\.`), /\n### [A-Z]\d+\.|\n## /)) || spec.slice(0, 12000);

    // 1. REQUIREMENTS - story-writer agent (text only).
    const requirements = run("story-writer", `FACTORY TASK MODE (brownfield). You are writing the requirements for ONE new feature of an existing product, to be handed to an engineer as a self-contained task. No Jira, no epics block, no priorities table: output only the story/stories for this feature.

PROJECT: ${cfg.repoDescription}
FEATURE: ${target.title}
SCOPE OF THIS TASK (binding - write acceptance criteria ONLY for this, each testable by calling the module's exported functions; mention nothing out of scope as a requirement):
${target.scope}
WHY / CONTEXT (from the approved product documents):
${storyText}
TECHNICAL NOTES (from the approved spec - use for precise, testable criteria; do not output code):
${specText}

Write the user story (or two) in your strict format, with specific, testable acceptance criteria covering the happy path, edge cases and error handling named above. Keep FR ids in a Covers: line where the documents give them. Output ONLY the stories.`, ["Read"]);

    // 2. IMPLEMENTATION + TESTS - developer agent, inside a file boundary.
    const devPrompt = (extra) => `FACTORY TASK MODE (brownfield). This run has NO Jira, NO Bitbucket and NO deploy: skip every step about sub-tasks, PRs, commits and deploys. You are MODIFYING an existing project - read existing code first and follow its conventions.

SLICE (the requirements, written by the story-writer):
${requirements}

SCOPE (binding): ${target.scope}

TECH SPEC (your section is binding):
${specText}

OWNS FILES (everything else is read-only):
- ${target.module}   (an existing stub module: implement the feature HERE, as named exports)
- ${target.testFile}   (create it: your unit tests)

Do this:
1. Implement the feature in ${target.module} as plain, pure, exported functions where possible (no database access - accept data as arguments), following project conventions.
2. Write unit tests in ${target.testFile} that cover EVERY acceptance criterion, including edge and error cases, in the same style and test framework as the project's existing tests (${cfg.profile.test.runner}); import the module the way those tests do. Every test must be able to FAIL: it must fail if your implementation is missing or wrong. No tautologies, no snapshot-only tests.
3. Run them: ${testOne(target.testFile)}   (and the full suite with: ${testAll.command}) - all green, nothing else broken.
4. Write TASK_INTERFACE.md at the repository root: for each public function, class or type, its ${lang} signature and one sentence on what it does. Signatures only - no implementation code.
${extra ?? ""}`;
    run("developer", devPrompt(), ["Read", "Edit", "Write", "Glob", "Grep", testAll.permission], { timeoutMs: 30 * 60 * 1000 });

    // 3. REVIEW - reviewer agent: TEST AUDIT + code review on the diff.
    const review = () => {
      git(dir, ["add", "-A"]);
      const d = git(dir, ["diff", "--cached", "--no-color", "--", "src/", "tests/"]).stdout;
      git(dir, ["reset", "-q"]);
      return run("reviewer", `MODE: TEST AUDIT, plus a normal code review. FACTORY TASK MODE: there is no PR, no Bitbucket and no Jira - the diff is below. Review the developer's implementation AND tests against the requirements. In the test audit, reject any test that could not fail (tautological, assertion-free, testing the mock instead of the code) and any acceptance criterion with no test. These tests become HIDDEN tests that another engineer must pass from the requirements ALONE, so also reject any test that asserts behaviour the requirements do not state (an input rule, an error type, an edge case no criterion mentions): list each under SPECIFICATION GAPS with the test name; any gap means CHANGES_REQUESTED (either the test goes or the requirement must say it).

SLICE (requirements):
${requirements}

SCOPE OF THIS TASK (binding - judge the work against this scope; anything listed as out of scope is deliberately left to other tasks and is NOT a gap):
${target.scope}

DIFF:
${d.slice(0, 60000)}

End your answer with exactly one line: VERDICT: APPROVED or VERDICT: CHANGES_REQUESTED`, ["Read", "Glob", "Grep"]);
    };
    let verdict = review();
    let rounds = 0;
    if (/VERDICT:\s*CHANGES_REQUESTED/.test(verdict)) {
      rounds = 1;
      run("developer", devPrompt(`\nREVIEW REMARKS TO ADDRESS (from the reviewer agent):\n${verdict.slice(-6000)}`), ["Read", "Edit", "Write", "Glob", "Grep", testAll.permission], { timeoutMs: 30 * 60 * 1000 });
      verdict = review();
    }
    const approved = /VERDICT:\s*APPROVED/.test(verdict);

    // 4. BUNDLE - split the developer's work into hidden tests and reference.
    const iface = fs.existsSync(path.join(dir, "TASK_INTERFACE.md")) ? read("TASK_INTERFACE.md") : "";
    for (const f of ["TASK_INTERFACE.md"]) fs.rmSync(path.join(dir, f), { force: true });
    git(dir, ["add", "-A"]);
    // Split the developer's work by file KIND (from the project profile), not by
    // folder name: source can live at the repo root (Python packages) or in src/.
    const changed = git(dir, ["diff", "--cached", "--name-only"]).stdout.split("\n").filter(Boolean);
    const testFilesChanged = changed.filter((f) => isTestFile(cfg.profile, f) || cfg.profile.testDirs.some((d) => d && f.startsWith(d)));
    const srcFilesChanged = changed.filter((f) => !testFilesChanged.includes(f) && isSourceFile(cfg.profile, f));
    const strays = changed.filter((f) => !testFilesChanged.includes(f) && !srcFilesChanged.includes(f));
    const diffOf = (files) => (files.length ? git(dir, ["diff", "--cached", "--no-color", "--", ...files]).stdout : "");
    const testsPatch = diffOf(testFilesChanged);
    const refPatch = diffOf(srcFilesChanged);
    git(dir, ["reset", "-q"]);

    const prompt = `# Feature request: ${target.title}

**Product:** ${cfg.repoDescription}

${requirements.trim()}

## Where
Implement this in \`${target.module}\`. The module exists but is empty. Provide these exports:

${iface.trim()}

## Constraints
- Implement in application code under \`src/\`. Do not add, edit or delete tests.
- Follow the project's existing conventions.
`;
    const id = taskId("feature-new", target.module, refPatch + testsPatch);
    const bundleDir = path.join(cfg.tasksDir, id);
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.writeFileSync(path.join(bundleDir, "PROMPT.md"), prompt);
    fs.writeFileSync(path.join(bundleDir, "tests.patch"), testsPatch);
    fs.writeFileSync(path.join(bundleDir, "reference.patch"), refPatch);
    fs.writeFileSync(path.join(bundleDir, "review.md"), verdict);
    writeJson(path.join(bundleDir, "task.json"), {
      id,
      type: "feature",
      layout: "additive",
      title: target.title,
      generator: {
        tier: "factory-agents",
        pipeline: ["story-writer", "developer", "reviewer (TEST AUDIT)", "validator"],
        reviewVerdict: approved ? "APPROVED" : "CHANGES_REQUESTED",
        reviewRounds: rounds,
        strayFilesDiscarded: strays,
        agents: usage,
        costUsd: Math.round(usage.reduce((n, u) => n + (u.costUsd || 0), 0) * 100) / 100,
      },
      source: { repo: cfg.repoName, commit: ref.ref, module: target.module, area: target.area, stories: target.stories, spec: target.spec },
      createdAt: new Date().toISOString(),
    });
    resetWorktree(cfg, dir);
    const v = validateAdditiveTask(cfg, bundleDir);
    const t = finalizeBundle(bundleDir, v);
    if (!approved) {
      // The reviewer is a gate too: a task the reviewer would not approve is not published.
      t.status = "invalid";
      writeJson(path.join(bundleDir, "task.json"), t);
    }
    const ok = v.valid && approved;
    log.push({ target: target.id, id, outcome: ok ? "valid" : "invalid", review: approved ? "APPROVED" : "CHANGES_REQUESTED", reasons: v.reasons, failToPass: v.failToPass.length, agents: usage });
    console.log(`${ok ? "VALID  " : "INVALID"} ${id}  review=${approved ? "APPROVED" : "CHANGES_REQUESTED"} rounds=${rounds} f2p=${v.failToPass.length} p2p=${v.passToPassCount} $${t.generator.costUsd}${v.valid ? "" : "  - " + v.reasons.join("; ")}`);
  } catch (e) {
    log.push({ target: target.id, outcome: "error", error: String(e.message).slice(0, 500), agents: usage });
    console.log(`ERROR   ${target.id}: ${String(e.message).slice(0, 300)}`);
  }
}
resetWorktree(cfg, dir);
writeJson(path.join(cfg.runsDir, `newfeature-${Date.now()}.json`), { targets: targets.map((t) => t.id), log });
