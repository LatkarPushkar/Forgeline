// Brownfield CHANGE REQUEST, end to end, scripted with the Software Factory's
// own agents and gates. The non-interactive counterpart of the orchestrator's
// change flow on an ADOPTED project (see BROWNFIELD MODE in SKILL.md).
//
//   node brownfield/change.mjs plan <project> "<change request>"   # story-writer + spec-writer -> Human Review
//   node brownfield/change.mjs build <project> <id>                # developer -> gate -> reviewer -> deploy
//                                                                  # dev -> qa (QA agent, live) -> uat (PM
//                                                                  # UAT_REVIEW) -> prod
//
// Checkpoint B is an approval checkpoint like #1-#5: the human approves (a reply
// in chat, the console, or this command) and the approval is recorded:
//   node brownfield/change.mjs approve-baseline <project>          # Checkpoint B
//
// The HUMAN's MOVES - the Human Review gate and what follows a park. Each one
// only records a decision; build does the work. They refuse to run without a
// person: in a terminal they ask for a typed confirmation, and the Factory
// Console runs them for "Your moves". An agent (no terminal) is always refused,
// and the pre-tool-use hook blocks them too.
//   node brownfield/change.mjs authorize <project> <id>            # Human Review -> In Development
//   node brownfield/change.mjs rework <project> <id>               # one more rework round for a change the
//                                                                  # reviewer parked (then: build)
//   node brownfield/change.mjs deliver <project> <id>              # resume deploy/qa/uat/prod of an approved,
//                                                                  # merged change that was parked (then: build)
// Project = output/<project>, adopted with brownfield/adopt.mjs.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { sh, claude, runTests, testCommandFor, coverageFor, coverageAt, redCheck as redCheckLib } from "../taskmode/lib.mjs";
import { loadProfile, isSourceFile, isTestFile } from "../taskmode/profile.mjs";
import { writeGraph, loadGraph, impact, describeImpact, summaryLine } from "./graph.mjs";
import { changedLines, judgeCoverage } from "./gate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [cmd, project, arg] = process.argv.slice(2);
if (!cmd || !project) usage();
if (!/^[a-z0-9][a-z0-9._-]*$/i.test(project)) fail(`invalid project name: ${project}`);
const repo = path.join(ROOT, "output", project);
const fdir = path.join(repo, ".factory");
const stateFile = path.join(fdir, "state.json");
if (!fs.existsSync(stateFile)) fail(`no adopted project at ${repo} (run brownfield/adopt.mjs first)`);
const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
const profile = loadProfile(repo);
const pcfg = { repoDir: repo, profile };
const save = () => { state.updatedAt = new Date().toISOString(); fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n"); };
const agentFile = (n) => path.join(ROOT, ".claude", "agents", `${n}.md`);
const modelOf = (n) => fs.readFileSync(agentFile(n), "utf8").match(/^model:\s*(\S+)/m)?.[1] ?? "sonnet";
const git = (args, opts = {}) => sh("git", args, { cwd: repo, ...opts });
const read = (rel) => fs.readFileSync(path.join(repo, rel), "utf8");
const cicd = (args) => sh("powershell", ["-ExecutionPolicy", "Bypass", "-File", path.join(ROOT, ".claude", "cicd", "cicd.ps1"), ...args], { cwd: ROOT, timeout: 45 * 60 * 1000 });
const changeDir = (id) => path.join(fdir, "changes", id);
const log = (id, line) => { fs.appendFileSync(path.join(changeDir(id), "run.log"), `[${new Date().toISOString()}] ${line}\n`); console.log(line); };
const usageOf = [];
function agent(id, name, prompt, tools, extra = {}) {
  const t0 = Date.now();
  const res = claude(prompt, { cwd: repo, model: modelOf(name), tools, agentFile: agentFile(name), timeoutMs: 40 * 60 * 1000, maxBudgetUsd: 5, ...extra });
  const u = { agent: name, model: modelOf(name), costUsd: res.total_cost_usd ?? null, turns: res.num_turns ?? null, durationMs: Date.now() - t0, error: res.is_error ? String(res.result).slice(0, 300) : null };
  usageOf.push(u);
  log(id, `agent ${name} (${u.model}): ${u.error ? "ERROR " + u.error : "done"} $${(u.costUsd ?? 0).toFixed(2)} ${u.turns ?? "?"} turns`);
  if (res.is_error) throw new Error(`${name} failed`);
  return String(res.result ?? "");
}
// The knowledge graph (brownfield/graph.mjs) of the code as it is now; built on
// first use, refreshed after every merged change.
const graphNow = () => loadGraph(repo) ?? writeGraph(repo, profile);
const BROWNFIELD = `BROWNFIELD PROJECT: you are MODIFYING an existing codebase the factory did not write. Read the surrounding code first and follow its conventions (see .factory/spec.md, reconstructed by the codebase-analyst). .factory/knowledge-graph.md maps the code: folders and their imports, routes, hubs, which tests cover which file, and which files implement which requirement - use it to find what a file touches before you change it. No Jira, no Bitbucket in this run: skip every step about sub-tasks, PRs and commits.`;

// A human's move: a person at a terminal who types the confirmation, or the
// Factory Console acting on a click in Your moves. Returns who made it.
async function humanMove(what, confirmWord) {
  const who = process.env.FACTORY_HUMAN || os.userInfo().username || "human";
  if (process.env.FACTORY_HUMAN_MOVE === "console") return `${who} (Factory Console)`;
  if (!(process.stdin.isTTY && process.stdout.isTTY)) fail(`${what} is a human's move. Run this command yourself in a terminal, or use Your moves in the Factory Console. An agent must never run it.`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${what}\nType ${confirmWord} to confirm: `);
  rl.close();
  if (answer.trim() !== confirmWord) fail("Not confirmed. Nothing changed.");
  return who;
}

async function main() {
switch (cmd) {
  case "approve-baseline": {
    if (state.approvals?.baseline) fail(`the baseline of ${project} is already approved`);
    // An approval checkpoint: recorded on the human's reply, like checkpoints #1-#5.
    const by = process.env.FACTORY_HUMAN_MOVE === "console" ? `${process.env.FACTORY_HUMAN || "a human"} (Factory Console)` : process.env.FACTORY_HUMAN || "human";
    state.approvals = { ...(state.approvals || {}), baseline: true, requirements: true, analysis: true, spec: true };
    state.phase_completed = "adopted";
    state.baselineApprovedBy = by;
    state.baselineApprovedAt = new Date().toISOString();
    save();
    console.log(`Checkpoint B recorded: baseline approved for ${project}`);
    break;
  }

  case "plan": {
    if (!state.approvals?.baseline) fail("Checkpoint B not passed: run approve-baseline first (a human decision)");
    const request = arg || fail("give the change request text");
    const id = String((state.changes?.length ?? 0) + 1).padStart(3, "0");
    fs.mkdirSync(changeDir(id), { recursive: true });
    log(id, `change ${id}: ${request}`);
    // The regression baseline at planning time.
    const base = runTests({ repoDir: repo }, repo);
    if (base.failedToRun) fail("baseline suite failed to run");
    fs.writeFileSync(path.join(changeDir(id), "baseline-tests.json"), JSON.stringify(Object.fromEntries(base.byId), null, 2));
    log(id, `baseline: ${[...base.byId.values()].filter((s) => s === "passed").length}/${base.byId.size} passing`);

    const requirements = read(".factory/requirements.md");
    const spec = read(".factory/spec.md");
    const graph = graphNow();
    log(id, `knowledge graph @ ${graph.commit}: ${summaryLine(graph)}`);
    const graphMd = read(".factory/knowledge-graph.md");
    const stories = agent(id, "story-writer", `CHANGE REQUEST on an existing product (brownfield). Write the user stories for THIS change only, in your strict format with testable acceptance criteria (happy path, edge and error cases). No epics block, no priority table. Put "Covers:" with the reconstructed FR ids it touches or extends.

CHANGE REQUEST: ${request}

RECONSTRUCTED REQUIREMENTS (from the codebase-analyst; the product as it exists today):
${requirements.slice(0, 14000)}

Output ONLY the stories.`, ["Read"]);
    fs.writeFileSync(path.join(changeDir(id), "stories.md"), stories);

    const delta = agent(id, "spec-writer", `DELTA SPEC for a change request on an existing codebase (brownfield). Read the code you need (you may Glob/Grep/Read the repository). Specify ONLY what changes: files to create/modify (exact paths), the contract (endpoint, request/response, status codes, auth), behaviour per acceptance criterion, error handling, and tests to add. Under a heading "SUPERSEDED TESTS" list any EXISTING test that pins the old behaviour and must change (exact file and test name), or "none". Under "OWNS FILES" list the exact files the developer may touch. Under "DEPLOY IMPACT" say whether deploy artifacts must change. Under "BLAST RADIUS" list, from the knowledge graph below, the files that import what you modify, the existing tests that exercise them and the requirements they implement - so the developer and reviewer know what else could break.

CHANGE REQUEST: ${request}

STORIES (approved scope):
${stories}

BASELINE SPEC (reconstructed):
${spec.slice(0, 14000)}

KNOWLEDGE GRAPH (deterministic, from the code at ${graph.commit}; the full graph is .factory/knowledge-graph.json):
${graphMd.slice(0, 12000)}`, ["Read", "Glob", "Grep"]);
    fs.writeFileSync(path.join(changeDir(id), "spec-delta.md"), delta);

    state.changes = [...(state.changes || []), { id, request, status: "human-review", plannedAt: new Date().toISOString(), agents: usageOf }];
    save();
    console.log(`\nchange ${id} is in HUMAN REVIEW. Read .factory/changes/${id}/stories.md and spec-delta.md.\nOnly a human authorizes the build: node brownfield/change.mjs authorize ${project} ${id} (in a terminal), or Your moves in the Factory Console.`);
    break;
  }

  case "authorize": {
    const c = (state.changes || []).find((x) => x.id === arg) || fail(`no change ${arg}`);
    if (c.status !== "human-review") fail(`change ${arg} is ${c.status}, not awaiting authorization`);
    const by = await humanMove(`Authorize change ${arg} of ${project} for build: ${c.request}\nRead .factory/changes/${arg}/stories.md and spec-delta.md first.`, arg);
    c.status = "in-development";
    c.authorizedAt = new Date().toISOString();
    c.authorizedBy = by;
    save();
    log(arg, `authorized by ${by}: moved to In Development`);
    break;
  }

  case "rework": {
    // A human allows one more rework round for a change the reviewer parked
    // before merge. Each further round needs its own human move.
    const c = (state.changes || []).find((x) => x.id === arg) || fail(`no change ${arg}`);
    if (!(c.status === "parked" && !c.merged && /reviewer/.test(c.parkedReason || ""))) fail(`change ${arg} can't get an extra rework round: it must be parked by the reviewer before merge (status ${c.status}, ${c.parkedReason ?? "no reason"})`);
    const reviews = fs.readdirSync(changeDir(arg)).filter((f) => /^review-\d+\.md$/.test(f)).sort((a, b) => parseInt(a.slice(7)) - parseInt(b.slice(7)));
    const by = await humanMove(`Allow one more rework round for change ${arg} of ${project} (parked: ${c.parkedReason}).\nThe last review is .factory/changes/${arg}/${reviews.at(-1) ?? "(none)"}.`, arg);
    c.status = "in-development";
    c.extraRework = [...(c.extraRework || []), { allowedBy: by, allowedAt: new Date().toISOString(), after: reviews.at(-1) ?? null, previousReason: c.parkedReason }];
    save();
    log(arg, `extra rework round ${c.extraRework.length} allowed by ${by}. Next: node brownfield/change.mjs build ${project} ${arg}`);
    break;
  }

  case "deliver": {
    // A human resumes delivery (deploy, qa, uat, prod) of a change whose build,
    // gate, review and merge already passed, after it was parked.
    const c = (state.changes || []).find((x) => x.id === arg) || fail(`no change ${arg}`);
    if (!(c.status === "parked" && c.gates?.review === "APPROVED" && c.merged)) fail(`change ${arg} can't resume delivery: it must be parked after an approved review and merge (status ${c.status})`);
    const by = await humanMove(`Resume delivery of change ${arg} of ${project} (parked: ${c.parkedReason}).`, arg);
    c.status = "in-development";
    c.resumeDelivery = true;
    c.resumedAt = new Date().toISOString();
    c.resumedBy = by;
    save();
    log(arg, `delivery resume allowed by ${by}. Next: node brownfield/change.mjs build ${project} ${arg}`);
    break;
  }

  case "build": {
    // build carries on from the last human move: a fresh authorization (full
    // build), an extra rework round (rework), or a resumed delivery (deliver).
    const c = (state.changes || []).find((x) => x.id === arg) || fail(`no change ${arg}`);
    if (c.status !== "in-development") fail(`change ${arg} is ${c.status}: a human must authorize it first (Human Review gate)`);
    const deliverOnly = !!c.resumeDelivery;
    const pendingRework = !deliverOnly && c.extraRework?.length && !c.extraRework.at(-1).startedAt ? c.extraRework.at(-1) : null;
    const reworkMode = !!pendingRework;
    let lastReview = "";
    if (reworkMode) {
      lastReview = pendingRework.after && fs.existsSync(path.join(changeDir(arg), pendingRework.after)) ? fs.readFileSync(path.join(changeDir(arg), pendingRework.after), "utf8") : "";
      pendingRework.startedAt = new Date().toISOString();
    }
    if (deliverOnly) c.resumeDelivery = false;
    save();
    const id = c.id;
    if (deliverOnly) log(id, `delivery resumed (allowed by ${c.resumedBy}; previously parked: ${c.parkedReason})`);
    const stories = fs.readFileSync(path.join(changeDir(id), "stories.md"), "utf8");
    const delta = fs.readFileSync(path.join(changeDir(id), "spec-delta.md"), "utf8");
    const baseline = JSON.parse(fs.readFileSync(path.join(changeDir(id), "baseline-tests.json"), "utf8"));
    const branch = `change/${id}`;
    const base = state.baseBranch || git(["rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim();
    state.baseBranch = base;
    // Everything language-specific comes from the project profile.
    const testCmd = testCommandFor(pcfg, repo);
    const devTools = ["Read", "Edit", "Write", "Glob", "Grep", testCmd.permission];
    const testDir = profile.testDirs.find(Boolean) || "the project's test folder";
    if (!deliverOnly) {
    git(["checkout", "-q", "-B", branch]);
    c.gates = {};

    const devPrompt = (extra = "") => `${BROWNFIELD}

SLICE (stories for this change, approved by a human):
${stories}

DELTA SPEC (binding; OWNS FILES there is your boundary):
${delta}

Implement the change and write unit tests (${profile.test.runner}, in the style of the existing tests, under ${testDir}) for its non-trivial logic, covering every acceptance criterion; every test must be able to fail. The integration gate proves red-before-green: it runs your new tests against the code WITHOUT your change and every one of them must FAIL there, then pass with it. Update ONLY the tests listed under SUPERSEDED TESTS that pin the old behaviour. Run: ${testCmd.command} (all green) before you finish.${extra}`;

    // Integration gate: baseline regression, new tests, coverage of changed code.
    const inDirs = (f, dirs) => dirs.some((d) => f.startsWith(d));
    const COVERAGE_MIN = Number(process.env.COVERAGE_MIN || 90);
    // The total coverage of the code before the change, measured once per change
    // on a clean checkout of the base branch.
    const baselineTotal = () => {
      if (c.baselineCoverage === undefined) {
        const b = coverageAt(pcfg, repo, base);
        c.baselineCoverage = b.files ? { tool: b.tool, total: b.total } : { tool: b.tool, error: b.error ?? "not measured" };
        save();
      }
      return c.baselineCoverage;
    };
    const gate = () => {
      const changed = git(["diff", "--name-only", base]).stdout.split("\n").filter(Boolean);
      const untracked = git(["ls-files", "--others", "--exclude-standard"]).stdout.split("\n").filter((f) => f && !f.startsWith(".factory/") && !f.startsWith(".tf-"));
      const changedSrc = [...changed, ...untracked].filter((f) => isSourceFile(profile, f));
      const changedTests = [...changed, ...untracked].filter((f) => isTestFile(profile, f) || (inDirs(f, profile.testDirs.filter(Boolean))));
      const run = runTests(pcfg, repo);
      // Tests that were already failing before the change are the baseline's
      // known failures (filed at adoption): never blamed on this change.
      const knownFailing = new Set(Object.keys(baseline).filter((t) => baseline[t] !== "passed"));
      const failing = [...run.byId].filter(([t, s]) => s === "failed" && !knownFailing.has(t)).map(([t]) => t);
      const superseded = Object.keys(baseline).filter((t) => run.byId.get(t) !== "passed" && changedTests.includes(t.split(" > ")[0]));
      const regressions = Object.keys(baseline).filter((t) => baseline[t] === "passed" && run.byId.get(t) !== "passed" && !superseded.includes(t));
      const added = [...run.byId.keys()].filter((t) => !(t in baseline));
      // Coverage (brownfield rule): >= COVERAGE_MIN % of the executable lines this
      // change added or modified, and the total may not fall below the baseline
      // (or below COVERAGE_MIN, when the baseline was above it). Not measurable =
      // the gate FAILS, unless a human waived coverage in .factory/project.json.
      const cov = coverageFor(pcfg, repo);
      const covGate = judgeCoverage(cov, changedLines(repo, base, changedSrc, untracked), { min: COVERAGE_MIN, baseline: baselineTotal().total ?? null, waived: profile.coverage?.waived ?? null });
      // RED before GREEN: the new tests must FAIL on the pre-change code.
      const red = redCheck(changedTests, added);
      const ok = !run.failedToRun && failing.filter((t) => !superseded.includes(t)).length === 0 && regressions.length === 0 && added.length > 0 && covGate.ok && red.notRed.length === 0 && !red.error;
      return { ok, total: run.byId.size, failing, knownFailing: [...knownFailing], regressions, superseded, addedTests: added.length, changedSrc, newTests: changedTests, coverage: covGate, red };
    };
    // RED before GREEN (taskmode/lib.mjs redCheck): every NEW test must fail on
    // a clean checkout of the pre-change code with only the tests copied in; the
    // gate's own run above proves it passes with the change.
    const redCheck = (testFiles, addedIds) => redCheckLib(pcfg, repo, base, testFiles, addedIds);
    const describe = (g) => `GATE ${g.ok ? "PASS" : "FAIL"}: ${g.total} tests, ${g.addedTests} new, ${g.failing.length} failing, ${g.regressions.length} regressions, ${g.superseded.length} superseded, red-before-green ${g.red?.error ? "ERROR " + g.red.error : `${g.red?.red}/${g.red?.checked} new tests fail on the old code${g.red?.notRed?.length ? ` (NOT red: ${g.red.notRed.slice(0, 5).join("; ")})` : ""}`}, coverage ${g.coverage.summary}`;

    if (reworkMode) log(id, `extra rework round allowed by ${c.extraRework.at(-1).allowedBy} (was parked: ${c.extraRework.at(-1).previousReason})`);
    agent(id, "developer", devPrompt(reworkMode
      ? `\n\nEXTRA REWORK ROUND (allowed by a human). Your implementation and tests for this change are already in the working tree: keep them, read them, and address ONLY the blocking findings in the review below (code review and TEST AUDIT). Do not rewrite what was approved.\n\nREVIEW REMARKS TO ADDRESS:\n${lastReview.slice(-8000)}`
      : ""), devTools);
    let g = gate();
    log(id, describe(g));
    for (let attempt = 1; !g.ok && attempt <= 2; attempt++) {
      agent(id, "developer", devPrompt(`\n\nFIX ATTEMPT ${attempt}/2 - the integration gate failed: ${JSON.stringify({ failing: g.failing.slice(0, 20), regressions: g.regressions.slice(0, 20), coverage: g.coverage.ok ? "ok" : { problem: g.coverage.summary, uncoveredChangedLines: g.coverage.uncovered }, addedTests: g.addedTests, testsThatPassWithoutYourChange: g.red?.notRed?.slice(0, 20) })}. Any test under testsThatPassWithoutYourChange cannot detect the change: make it assert the NEW behaviour (it must fail on the old code), or remove it.`), devTools);
      g = gate();
      log(id, describe(g));
    }
    c.gates.integration = g;
    if (!g.ok) return park(c, "integration gate failed after 2 fix attempts");

    // Code review + test audit (reviewer agent), one fix round.
    const review = () => {
      git(["add", "-A"]);
      const d = git(["diff", "--cached", "--no-color", base, "--", ".", ":(exclude).factory"]).stdout;
      git(["reset", "-q"]);
      // Blast radius from the pre-change knowledge graph: what depends on the changed source.
      const blast = describeImpact(impact(graphNow(), g.changedSrc));
      fs.writeFileSync(path.join(changeDir(id), "blast-radius.txt"), blast + "\n");
      return agent(id, "reviewer", `Code review of a brownfield change, plus MODE: TEST AUDIT on its tests. No PR or Bitbucket in this run: the diff is below. Changes to tests listed under SUPERSEDED TESTS are intended. The integration gate already passed (${describe(g)}).

RED-BEFORE-GREEN LIMIT: a new test FILE that cannot even load on the pre-change code (it imports something this change adds) counts as red as a whole, so in your TEST AUDIT check each test in such a file yourself: would it fail if the new behaviour were wrong?

BLAST RADIUS (knowledge graph of the code before this change - check that the change cannot break these callers, routes and requirements; the full suite above is green, so look for behaviour the tests don't pin):
${blast}

SLICE:
${stories}

DELTA SPEC:
${delta}

DIFF:
${d.slice(0, 70000)}

End with exactly one line: VERDICT: APPROVED or VERDICT: CHANGES_REQUESTED`, ["Read", "Glob", "Grep"]);
    };
    // Reviews are numbered on from any earlier rounds (an extra rework round keeps review-1/2).
    const saveReview = (text) => {
      const n = fs.readdirSync(changeDir(id)).filter((f) => /^review-\d+\.md$/.test(f)).length + 1;
      fs.writeFileSync(path.join(changeDir(id), `review-${n}.md`), text);
    };
    let verdict = review();
    saveReview(verdict);
    // An extra round a human allowed gets no further rework round of its own.
    if (!reworkMode && /VERDICT:\s*CHANGES_REQUESTED/.test(verdict)) {
      log(id, "reviewer: CHANGES_REQUESTED -> Return to Development (rework outranks everything)");
      agent(id, "developer", devPrompt(`\n\nREVIEW REMARKS TO ADDRESS:\n${verdict.slice(-6000)}`), devTools);
      g = gate();
      log(id, describe(g));
      c.gates.integration = g;
      if (!g.ok) return park(c, "integration gate failed after review rework");
      verdict = review();
      saveReview(verdict);
    }
    c.gates.review = /VERDICT:\s*APPROVED/.test(verdict) ? "APPROVED" : "CHANGES_REQUESTED";
    log(id, `reviewer: ${c.gates.review}`);
    if (c.gates.review !== "APPROVED") return park(c, "reviewer did not approve after one rework round");

    // Merge the change (the wave commit) onto main.
    git(["add", "-A"]);
    git(["-c", "user.name=software-factory", "-c", "user.email=factory@example.invalid", "commit", "-qm", `change ${id}: ${c.request}`], { check: true });
    git(["checkout", "-q", base]);
    git(["merge", "-q", "--ff-only", branch], { check: true });
    log(id, `merged ${branch} -> ${base} @ ${git(["rev-parse", "--short", "HEAD"]).stdout.trim()}`);
    c.merged = true;
    // The code changed: refresh the knowledge graph so the next change plans on it.
    const ng = writeGraph(repo, profile);
    state.knowledge_graph = { file: ".factory/knowledge-graph.md", explorer: ".factory/knowledge-graph.html", commit: ng.commit, stats: ng.insights.stats };
    log(id, `knowledge graph refreshed @ ${ng.commit}: ${summaryLine(ng)}`);
    save();
    }
    delete c.parkedReason;

    let tag = git(["rev-parse", "--short", "HEAD"]).stdout.trim();
    const commitTests = (msg) => {
      for (const d of profile.testDirs) git(["add", "-A", "--", d || "."]);
      git(["-c", "user.name=software-factory", "-c", "user.email=factory@example.invalid", "commit", "-qm", msg]);
    };
    const deployable = profile.deployable !== false && state.deploy !== "skip";
    c.deployable = deployable;
    let qaOut;

    if (!deployable) {
      // A library, CLI or anything without a runtime: no environments to
      // promote through. QA verifies the acceptance criteria locally with the
      // project's own test runner; the PM judges on that evidence.
      log(id, "not deployable (profile.deployable = false): dev/qa/uat/prod skipped; QA verifies locally");
      c.gates.dev = c.gates.qaPromote = c.gates.uatPromote = c.gates.prod = "skipped (not deployable)";
      qaOut = agent(id, "qa", `${BROWNFIELD}

You are verifying ONE change. This project is not deployed (it is a ${profile.language} library or tool), so verify it LOCALLY: write acceptance tests for every acceptance criterion below, through the project's PUBLIC interface (not internals), in its own framework (${profile.test.runner}) under ${testDir}. Then run the FULL suite with: ${testCmd.command}
Report every test result. End with exactly one line: QA: PASS or QA: FAIL

STORIES:
${stories}

DELTA SPEC:
${delta}`, ["Read", "Write", "Edit", "Glob", "Grep", testCmd.permission]);
      fs.writeFileSync(path.join(changeDir(id), "qa-report.md"), qaOut);
      const rerun = runTests(pcfg, repo);
      // Tests already failing before the change (the baseline's known failures) never block it.
      const red = [...rerun.byId].filter(([t, s]) => s === "failed" && baseline[t] !== "failed").map(([t]) => t);
      c.gates.qa = /QA:\s*PASS/.test(qaOut) && !rerun.failedToRun && red.length === 0 ? "PASS" : "FAIL";
      log(id, `QA (local acceptance tests, suite re-run by the factory: ${rerun.byId.size} tests, ${red.length} failing): ${c.gates.qa}`);
      commitTests(`qa: change ${id} acceptance tests`);
      if (c.gates.qa !== "PASS") return park(c, "QA failed (a red test blocks the change)");
      const pm = agent(id, "product-manager", `MODE: UAT_REVIEW. This change is to a ${profile.language} library/tool with no deployed environment, so judge whether it delivers its stories' outcomes from the QA evidence below. Text only.

STORIES:
${stories}

QA REPORT (acceptance tests through the public interface; the factory re-ran the full suite: ${rerun.byId.size} tests, 0 new failures):
${qaOut.slice(-8000)}

End with exactly one line: UAT: APPROVED or UAT: REJECTED`, ["Read"]);
      fs.writeFileSync(path.join(changeDir(id), "uat-review.md"), pm);
      c.gates.uat = /UAT:\s*APPROVED/.test(pm) ? "APPROVED" : "REJECTED";
      log(id, `PM acceptance review: ${c.gates.uat}`);
      if (c.gates.uat !== "APPROVED") return park(c, "PM rejected the change");
    } else {
    // First deploy of an adopted project: the cicd-deployer writes the deploy
    // artifacts (none exist) or adapts existing ones to the factory contract
    // (resource names = project slug).
    if (!state.deployAdapted) {
      const hasDeploy = fs.existsSync(path.join(repo, "deploy", "k8s"));
      agent(id, "cicd-deployer", hasDeploy
        ? `BROWNFIELD FIRST DEPLOY. This project was adopted (not built by the factory) under the slug "${project}". Its deploy/ artifacts already exist but were written for another name. Adapt them to the factory contract WITHOUT changing application code: in deploy/k8s, the Deployment and the app Service must be named "${project}", the app container image must be "${project}:__TAG__" (keep the placeholders __NS__ __TAG__ __UNLEASH_ENV__ __PROMJOB__ __POSTHOG_KEY__ where present), and every reference to the renamed Deployment/Service/image must follow. Leave resource limits, secrets, configmaps and databases as they are. Do NOT run cicd.ps1 or any deploy: only edit files under deploy/. Report what you changed.`
        : `BROWNFIELD FIRST DEPLOY. This project was adopted (not built by the factory) under the slug "${project}" and has no factory deploy artifacts. Read .factory/analysis.md and .factory/spec.md (how it is built, run and configured), then WRITE them following your instructions: deploy/Dockerfile (multi-stage, non-root, HEALTHCHECK) and deploy/k8s/ manifests using the placeholders __NS__ and __TAG__ (and __UNLEASH_ENV__ / __PROMJOB__ / __POSTHOG_KEY__ only if the app uses them), with the Deployment and Service named "${project}", the image "${project}:__TAG__", and requests AND limits inside the cluster budget. Add a database only if the app needs one. Do NOT change application code and do NOT run cicd.ps1. Report what you wrote, including the health path.`,
        ["Read", "Write", "Edit", "Glob", "Grep"]);
      git(["add", "deploy"]);
      git(["-c", "user.name=software-factory", "-c", "user.email=factory@example.invalid", "commit", "-qm", hasDeploy ? "deploy: adapt artifacts to the factory contract (brownfield first deploy)" : "deploy: factory deploy artifacts (brownfield first deploy)"]);
      state.deployAdapted = true;
      save();
      tag = git(["rev-parse", "--short", "HEAD"]).stdout.trim();
    }

    // dev: build ONCE (the image every environment will run), deploy, smoke.
    let r = cicd(["build", project, tag]);
    fs.writeFileSync(path.join(changeDir(id), "build.log"), r.stdout + r.stderr);
    c.gates.build = /OK - built|built/i.test(r.stdout) && r.status === 0 ? "built" : "failed";
    log(id, `build ${project}:${tag}: ${c.gates.build}`);
    if (c.gates.build !== "built") return park(c, "image build failed (see build.log)");
    r = cicd(["deploy", project, "dev", tag]);
    fs.writeFileSync(path.join(changeDir(id), "deploy-dev.log"), r.stdout + r.stderr);
    c.gates.dev = /OK - deployed/.test(r.stdout) ? "deployed" : "failed";
    log(id, `dev deploy (${tag}): ${c.gates.dev}`);
    if (c.gates.dev !== "deployed") return park(c, "dev deploy failed (see deploy-dev.log)");
    r = cicd(["smoke", project, "dev"]);
    log(id, `dev smoke: ${(r.stdout.trim().split("\n").pop() || "").trim()}`);

    // qa: promote the SAME artifact; QA agent verifies the stories live.
    r = cicd(["promote", project, "qa"]);
    fs.writeFileSync(path.join(changeDir(id), "promote-qa.log"), r.stdout + r.stderr);
    c.gates.qaPromote = /OK - deployed/.test(r.stdout) ? "promoted" : "failed";
    log(id, `promote qa: ${c.gates.qaPromote}`);
    if (c.gates.qaPromote !== "promoted") return park(c, "promotion to qa failed");
    const url = (cicd(["open", project, "qa"]).stdout.match(/URL (http\S+)/) || [])[1];
    log(id, `qa reachable at ${url}`);
    // A project-level e2e package (e.g. a Playwright folder with its own
    // package.json) needs its dependencies before QA can use it.
    for (const d of profile.testDirs.filter(Boolean).map((t) => path.join(repo, t, "e2e"))) {
      if (fs.existsSync(path.join(d, "package.json")) && !fs.existsSync(path.join(d, "node_modules"))) sh("npm", ["ci", "--no-audit", "--no-fund"], { cwd: d, shell: true });
    }
    qaOut = agent(id, "qa", `${BROWNFIELD}

You are verifying ONE change against the LIVE qa environment at ${url} (namespace ${project}-qa). Use the project's existing end-to-end setup if it has one (see .factory/analysis.md and .factory/spec.md - for example a Playwright suite and its helpers); otherwise write a small HTTP/API check under ${testDir} with tools the project already has. Cover every acceptance criterion below. The qa environment's data is fresh: if you need a signed-in session, create it through the app's own sign-up or bootstrap flow. Point the tests at ${url}.
Report every test result. End with exactly one line: QA: PASS or QA: FAIL

STORIES:
${stories}

DELTA SPEC:
${delta}`, ["Read", "Write", "Edit", "Glob", "Grep", "Bash"]);
    fs.writeFileSync(path.join(changeDir(id), "qa-report.md"), qaOut);
    // The factory re-runs the suite itself: QA's own PASS line is never enough.
    const qaRerun = runTests(pcfg, repo);
    const qaRed = [...qaRerun.byId].filter(([t, s]) => s === "failed" && baseline[t] !== "failed").map(([t]) => t);
    c.gates.qa = /QA:\s*PASS/.test(qaOut) && !qaRerun.failedToRun && qaRed.length === 0 ? "PASS" : "FAIL";
    log(id, `QA (live qa env; suite re-run by the factory: ${qaRerun.byId.size} tests, ${qaRed.length} new failures): ${c.gates.qa}`);
    commitTests(`qa: change ${id} live verification suite`);
    if (c.gates.qa !== "PASS") return park(c, "QA failed in the qa environment (a red test blocks all promotion)");

    // uat: promote; PM acceptance (product-manager, UAT_REVIEW).
    r = cicd(["promote", project, "uat"]);
    c.gates.uatPromote = /OK - deployed/.test(r.stdout) ? "promoted" : "failed";
    log(id, `promote uat: ${c.gates.uatPromote}`);
    if (c.gates.uatPromote !== "promoted") return park(c, "promotion to uat failed");
    const uatUrl = (cicd(["open", project, "uat"]).stdout.match(/URL (http\S+)/) || [])[1];
    const probe = async (p) => { try { const res = await fetch(uatUrl + p); return `${p} -> ${res.status} ${(await res.text()).slice(0, 300)}`; } catch (e) { return `${p} -> ${e.message}`; } };
    // Probe paths come from the profile (healthPath, uatProbes), never hard-coded.
    const probes = [profile.healthPath || "/health", "/", ...(profile.uatProbes || [])];
    const evidence = (await Promise.all([...new Set(probes)].map(probe))).join("\n");
    const pm = agent(id, "product-manager", `MODE: UAT_REVIEW. Judge whether this change delivers its stories' user-visible outcomes in the uat environment, using the evidence below. Text only.

STORIES:
${stories}

QA REPORT (from the qa environment, same artifact):
${qaOut.slice(-8000)}

LIVE UAT PROBES (unauthenticated requests against ${uatUrl}):
${evidence}

End with exactly one line: UAT: APPROVED or UAT: REJECTED`, ["Read"]);
    fs.writeFileSync(path.join(changeDir(id), "uat-review.md"), pm);
    c.gates.uat = /UAT:\s*APPROVED/.test(pm) ? "APPROVED" : "REJECTED";
    log(id, `PM UAT review: ${c.gates.uat}`);
    if (c.gates.uat !== "APPROVED") return park(c, "PM rejected in uat");

    // prod: promote; smoke; Done.
    r = cicd(["promote", project, "prod"]);
    c.gates.prod = /OK - deployed/.test(r.stdout) ? "promoted" : "failed";
    log(id, `promote prod: ${c.gates.prod}`);
    if (c.gates.prod !== "promoted") return park(c, "promotion to prod failed");
    r = cicd(["smoke", project, "prod"]);
    log(id, `prod smoke: ${(r.stdout.trim().split("\n").pop() || "").trim()}`);
    }
    c.status = "done";
    c.tag = tag;
    c.doneAt = new Date().toISOString();
    c.agents = [...(c.agents || []), ...usageOf];
    c.costUsd = Math.round(c.agents.reduce((n, u) => n + (u.costUsd || 0), 0) * 100) / 100;
    save();
    log(id, `change ${id} DONE: ${deployable ? `live in prod (${tag})` : `merged (${tag}); not deployable, so no environments`}, agent cost $${c.costUsd}`);
    break;
  }
  default:
    usage();
}
}
await main();

function park(c, why) {
  c.status = "parked";
  c.parkedReason = why;
  c.agents = [...(c.agents || []), ...usageOf];
  save();
  log(c.id, `PARKED: ${why} - a human decides what happens next`);
  process.exitCode = 2;
}
function usage() {
  console.error("usage: node brownfield/change.mjs plan|build <project> [request|id]\n       human moves: approve-baseline <project> | authorize|rework|deliver <project> <id>");
  process.exit(1);
}
function fail(msg) {
  console.error(msg);
  process.exit(1);
}
