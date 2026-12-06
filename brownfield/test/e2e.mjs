// End-to-end test of a brownfield change request (brownfield/change.mjs) with
// no model calls: brownfield/test/fake-claude.mjs plays every agent. Each
// scenario builds a small adopted Python project (unittest + coverage.py, with
// one test that was already failing before any change) in output/, runs
// plan -> authorize -> build, checks the gate's verdict, and removes the project.
//
//   node brownfield/test/e2e.mjs [scenario...]
// Needs Python with coverage.py (pip install coverage).
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const FAKE = path.join(ROOT, "brownfield", "test", "fake-claude.mjs");
const SCENARIOS = ["good", "uncovered", "notred", "review-reject", "nocov", "waived"];
const pick = process.argv.slice(2);
let failed = 0;

const check = (label, ok, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${ok || !detail ? "" : "  - " + detail}`);
  if (!ok) failed++;
};

function setup(slug, scenario) {
  const dir = path.join(ROOT, "output", slug);
  fs.rmSync(dir, { recursive: true, force: true });
  const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
  w("requirements.txt", "coverage\n");
  w("calc/__init__.py", "");
  w("calc/ops.py", `"""Small arithmetic helpers."""\n\n\ndef add(a, b):\n    return a + b\n\n\ndef sub(a, b):\n    return a - b\n`);
  w("tests/__init__.py", "");
  w("tests/test_ops.py", `import unittest\n\nfrom calc.ops import add, sub\n\n\nclass OpsTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n\n    def test_sub(self):\n        self.assertEqual(sub(5, 3), 2)\n\n    def test_known_bug(self):\n        # Failing before any change: the baseline's known failure.\n        self.assertEqual(sub(1, 1), 1)\n\n\nif __name__ == "__main__":\n    unittest.main()\n`);
  w(".gitignore", "__pycache__/\n.factory/\n.tf-*/\n");
  const git = (...a) => spawnSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "import");
  const profile = { language: "python", srcDirs: [""], testDirs: ["tests/"], test: { runner: "unittest" }, deployable: false };
  if (scenario === "nocov" || scenario === "waived") profile.coverage = { tool: "go" }; // not installed here: coverage cannot be measured
  if (scenario === "waived") profile.coverage.waived = "test: a human accepted this project without coverage";
  w(".factory/project.json", JSON.stringify(profile, null, 2));
  w(".factory/requirements.md", "# Requirements\n\n## Epic 1: Arithmetic\n- FR-1.1 add and subtract (`calc/ops.py`, `tests/test_ops.py`)\n");
  w(".factory/spec.md", "# Spec\n\nFlat package `calc`, unittest tests in `tests/`.\n");
  w(".factory/state.json", JSON.stringify({ project_name: slug, origin: { type: "brownfield", source: "test" }, approvals: { baseline: true }, phase_completed: "adopted" }, null, 2));
  return dir;
}

function change(args, env = {}) {
  const r = spawnSync(process.execPath, [path.join(ROOT, "brownfield", "change.mjs"), ...args], {
    cwd: ROOT, encoding: "utf8", timeout: 10 * 60 * 1000,
    env: { ...process.env, FACTORY_CLAUDE: FAKE, FACTORY_HUMAN_MOVE: "", ...env },
  });
  return { status: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
const stateOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, ".factory", "state.json"), "utf8"));
const console_ = { FACTORY_HUMAN_MOVE: "console", FACTORY_HUMAN: "e2e test" };

for (const scenario of SCENARIOS.filter((s) => !pick.length || pick.includes(s))) {
  const slug = `zz-bftest-${scenario}`;
  console.log(`\n${scenario}`);
  const dir = setup(slug, scenario);
  try {
    const env = { FAKE_SCENARIO: scenario };
    const plan = change(["plan", slug, "Add mul(a, b)"], env);
    check("plan: change waits in Human Review", plan.status === 0 && stateOf(dir).changes?.[0]?.status === "human-review", plan.out.slice(-300));

    const agentTry = change(["authorize", slug, "001"], env);
    check("authorize without a person is refused", agentTry.status !== 0 && /human's move/.test(agentTry.out) && stateOf(dir).changes[0].status === "human-review", agentTry.out.slice(-200));
    const early = change(["build", slug, "001"], env);
    check("build before authorization is refused", early.status !== 0 && /authorize it first/.test(early.out), early.out.slice(-200));
    const auth = change(["authorize", slug, "001"], { ...env, ...console_ });
    const a = stateOf(dir).changes[0];
    check("authorize from the console records who", auth.status === 0 && a.status === "in-development" && /e2e test \(Factory Console\)/.test(a.authorizedBy), auth.out.slice(-200));

    const build = change(["build", slug, "001"], env);
    let c = stateOf(dir).changes[0];
    const g = c.gates?.integration;
    if (scenario === "good") {
      check("gate passes despite the known failing test", g?.ok === true && g.knownFailing.some((t) => /test_known_bug/.test(t)) && !g.failing.length, JSON.stringify(g?.coverage?.summary ?? g));
      check("coverage judged on the changed lines (100%)", g?.coverage?.changedPct === 100 && g.coverage.changedLines > 0 && typeof g.coverage.total === "number", g?.coverage?.summary);
      check("baseline total recorded", typeof c.baselineCoverage?.total === "number", JSON.stringify(c.baselineCoverage));
      check("red-before-green: 2/2 new tests fail on the old code", g?.red?.red === 2 && g.red.checked === 2, JSON.stringify(g?.red));
      check("local QA is not blocked by the known failure; change done", c.gates.qa === "PASS" && c.status === "done", `${c.status} ${c.parkedReason ?? ""} ${build.out.slice(-300)}`);
    } else if (scenario === "uncovered") {
      check("gate fails on uncovered changed lines and parks", c.status === "parked" && /integration gate/.test(c.parkedReason) && g?.coverage?.ok === false && Array.isArray(g.coverage.uncovered["calc/ops.py"]), g?.coverage?.summary);
      check("the developer was told which lines", /uncoveredChangedLines/.test(fs.readFileSync(path.join(dir, ".factory", "changes", "001", "run.log"), "utf8")) || g.coverage.changedPct < 90, g?.coverage?.summary);
    } else if (scenario === "notred") {
      check("a test that passes without the change fails the gate", c.status === "parked" && g?.red?.notRed?.some((t) => /test_add_still_works/.test(t)), JSON.stringify(g?.red));
    } else if (scenario === "nocov") {
      check("coverage that cannot be measured fails the gate", c.status === "parked" && g?.coverage?.ok === false && /not measured/.test(g.coverage.summary), g?.coverage?.summary);
    } else if (scenario === "waived") {
      check("a human's waiver lets an unmeasured project pass", c.status === "done" && g?.coverage?.ok === true && /waived by a human/.test(g.coverage.summary), `${c.status} ${g?.coverage?.summary}`);
    } else if (scenario === "review-reject") {
      check("two CHANGES_REQUESTED park the change for a human", c.status === "parked" && /reviewer did not approve/.test(c.parkedReason) && !c.merged, `${c.status} ${c.parkedReason}`);
      const r1 = change(["rework", slug, "001"], env);
      check("rework without a person is refused", r1.status !== 0 && /human's move/.test(r1.out) && stateOf(dir).changes[0].status === "parked", r1.out.slice(-200));
      const r2 = change(["rework", slug, "001"], { ...env, ...console_ });
      c = stateOf(dir).changes[0];
      check("rework from the console only records the decision", r2.status === 0 && c.status === "in-development" && c.extraRework?.length === 1 && !c.extraRework[0].startedAt, r2.out.slice(-200));
      const b2 = change(["build", slug, "001"], env);
      c = stateOf(dir).changes[0];
      check("build runs the extra round and the change is done", c.status === "done" && !!c.extraRework[0].startedAt && c.gates.review === "APPROVED", `${c.status} ${c.parkedReason ?? ""} ${b2.out.slice(-300)}`);
      const r3 = change(["rework", slug, "001"], { ...env, ...console_ });
      check("no rework on a change that is done", r3.status !== 0, r3.out.slice(-200));
    }
  } finally {
    if (!process.env.KEEP) fs.rmSync(dir, { recursive: true, force: true });
  }
}
console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL BROWNFIELD CHECKS PASS");
process.exit(failed ? 1 : 0);
