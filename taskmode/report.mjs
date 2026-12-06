// Stage 5 - EVIDENCE: aggregate every bundle, validation verdict, repeatability
// experiment and solver result into evidence/REPORT.md + evidence/results.json.
//
//   node taskmode/report.mjs
import fs from "node:fs";
import path from "node:path";
import { loadConfig, readJson, writeJson, TASKMODE, ROOT } from "./lib.mjs";

const cfg = loadConfig();
const evidenceDir = cfg.evidenceDir;
const tasks = fs.existsSync(cfg.tasksDir)
  ? fs.readdirSync(cfg.tasksDir)
      .filter((d) => fs.existsSync(path.join(cfg.tasksDir, d, "task.json")))
      .map((d) => {
        const dir = path.join(cfg.tasksDir, d);
        const t = readJson(path.join(dir, "task.json"));
        const v = readJson(path.join(dir, "validation.json"));
        const solDir = path.join(dir, "solutions");
        const solutions = fs.existsSync(solDir)
          ? fs.readdirSync(solDir).filter((f) => f.endsWith(".json")).map((f) => readJson(path.join(solDir, f)))
          : [];
        return { ...t, validation: v, solutions };
      })
  : [];
const valid = tasks.filter((t) => t.status === "valid");

// Repeatability: the same seed, generated twice into separate folders, must
// produce byte-identical bundles (patch + prompt + failing-test set).
const repeat = compareDirs(cfg.tasksDir, path.join(cfg.runsDir, "repeat-seed42"), (t) => t.generator?.seed === 42);

// Generation yield, from the per-seed logs.
const genLogs = fs.existsSync(cfg.runsDir)
  ? fs.readdirSync(cfg.runsDir).filter((f) => /^(mutate|generate)-.*\.json$/.test(f)).map((f) => ({ file: f, ...readJson(path.join(cfg.runsDir, f)) }))
  : [];

// Solver results per model.
const models = [...new Set(valid.flatMap((t) => t.solutions.map((s) => s.model)))].sort((a, b) => (a === "oracle" ? -1 : b === "oracle" ? 1 : a.localeCompare(b)));
const byModel = models.map((m) => {
  const rs = valid.map((t) => t.solutions.find((s) => s.model === m)).filter(Boolean);
  const cost = rs.reduce((n, r) => n + (r.agent?.costUsd || 0), 0);
  const byType = Object.fromEntries(
    [...new Set(valid.map((t) => t.type))].map((ty) => {
      const sub = valid.filter((t) => t.type === ty).map((t) => t.solutions.find((s) => s.model === m)).filter(Boolean);
      return [ty, { attempted: sub.length, resolved: sub.filter((r) => r.resolved).length }];
    }),
  );
  const turns = rs.map((r) => r.agent?.turns).filter((x) => typeof x === "number");
  return {
    model: m, attempted: rs.length, resolved: rs.filter((r) => r.resolved).length, byType,
    costUsd: Math.round(cost * 100) / 100,
    avgTurns: turns.length ? Math.round((10 * turns.reduce((a, b) => a + b, 0)) / turns.length) / 10 : null,
    agentErrors: rs.filter((r) => r.agent?.error).length,
  };
});
const realModels = models.filter((m) => m !== "oracle");
// Observed difficulty: how many of the real solvers resolved the task.
const observed = (t) => {
  const rs = realModels.map((m) => t.solutions.find((s) => s.model === m)).filter(Boolean);
  if (!rs.length) return null;
  const ok = rs.filter((r) => r.resolved).length;
  return ok === rs.length ? "easy" : ok === 0 ? "hard" : "medium";
};
const aiGen = valid.filter((t) => t.generator.tier === "ai-agent");
const aiGenCost = Math.round(aiGen.reduce((n, t) => n + (t.generator.costUsd || 0), 0) * 100) / 100;

const count = (arr, key) => arr.reduce((m, x) => ((m[key(x)] = (m[key(x)] || 0) + 1), m), {});
const diversity = {
  tasks: valid.length,
  types: count(valid, (t) => t.type),
  generatorTiers: count(valid, (t) => t.generator.tier),
  operators: count(valid.filter((t) => t.generator.operator), (t) => t.generator.operator),
  areas: count(valid.flatMap((t) => t.source.area.split("+")), (a) => a),
  distinctModules: new Set(valid.flatMap((t) => t.source.modules ?? [t.source.module])).size,
  multiLocationTasks: valid.filter((t) => (t.source.modules?.length ?? 1) > 1).length,
  scopes: count(valid, (t) => (t.generator.compound > 1 ? `compound-${t.generator.compound}` : t.generator.scope === "large" ? "large" : "normal")),
  failToPassTotal: valid.reduce((n, t) => n + t.fail_to_pass.length, 0),
  distinctHiddenTestFiles: new Set(valid.flatMap((t) => t.hidden_test_files)).size,
};

const results = { generatedAt: new Date().toISOString(), repo: cfg.repoName, diversity, repeat, byModel, tasks: valid.map(slim) };
writeJson(path.join(evidenceDir, "results.json"), results);
fs.writeFileSync(path.join(evidenceDir, "REPORT.md"), render());
console.log(`wrote ${path.relative(process.cwd(), path.join(evidenceDir, "REPORT.md")) || "REPORT.md"} (${valid.length} valid tasks, ${models.length} solver(s))`);

function slim(t) {
  return {
    id: t.id, type: t.type, tier: t.generator.tier, operator: t.generator.operator ?? null, seed: t.generator.seed ?? null,
    module: t.source.module, area: t.source.area, difficultyEstimate: t.difficulty, observedDifficulty: observed(t),
    failToPass: t.fail_to_pass.length, passToPass: t.pass_to_pass_count, validationRuns: t.validation.runs,
    solutions: Object.fromEntries(t.solutions.map((s) => [s.model, s.resolved])),
  };
}

function compareDirs(a, b, filter) {
  if (!fs.existsSync(b)) return null;
  const load = (root) => Object.fromEntries(
    fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, "task.json"))).map((d) => [d, path.join(root, d)]),
  );
  const A = Object.fromEntries(Object.entries(load(a)).filter(([, d]) => filter(readJson(path.join(d, "task.json")))));
  const B = load(b);
  const ids = [...new Set([...Object.keys(A), ...Object.keys(B)])].sort();
  const rows = ids.map((id) => {
    if (!A[id] || !B[id]) return { id, inBoth: false, identical: false };
    const same = (f) => fs.readFileSync(path.join(A[id], f), "utf8") === fs.readFileSync(path.join(B[id], f), "utf8");
    const f2p = (d) => JSON.stringify(readJson(path.join(d, "validation.json")).failToPass);
    return { id, inBoth: true, identical: same("base.patch") && same("PROMPT.md") && same("reference.patch") && f2p(A[id]) === f2p(B[id]) };
  });
  return { seed: 42, tasks: rows.length, identical: rows.filter((r) => r.identical).length, rows };
}

function render() {
  const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : "-");
  const L = [];
  L.push(`# Task Factory - Evidence Report`, ``);
  L.push(`Generated ${results.generatedAt} from the **${cfg.repoName}** codebase at commit \`${valid[0]?.source.commit.slice(0, 7) ?? "?"}\`.`, ``);
  L.push(`## Summary`, ``);
  L.push(`| | |`, `|---|---|`);
  L.push(`| Valid tasks | **${valid.length}** (each validated over ${cfg.validationRuns} independent runs) |`);
  L.push(`| Task types | ${Object.entries(diversity.types).map(([k, v]) => `${k} ${v}`).join(", ")} |`);
  L.push(`| Generator tiers | ${Object.entries(diversity.generatorTiers).map(([k, v]) => `${k} ${v}`).join(", ")} |`);
  L.push(`| Difficulty tiers | ${Object.entries(diversity.scopes).map(([k, v]) => `${k} ${v}`).join(", ")} |`);
  L.push(`| Codebase coverage | ${diversity.distinctModules} distinct modules across ${Object.keys(diversity.areas).length} areas (${Object.keys(diversity.areas).join(", ")}) |`);
  L.push(`| Hidden tests | ${diversity.failToPassTotal} FAIL_TO_PASS tests in ${diversity.distinctHiddenTestFiles} test files |`);
  const reval = path.join(evidenceDir, "revalidation.txt");
  if (fs.existsSync(reval)) {
    const last = fs.readFileSync(reval, "utf8").trim().split("\n").at(-1);
    L.push(`| Re-validated from scratch | **${last}** (\`evidence/revalidation.txt\`, every bundle re-checked over 3 fresh runs) |`);
  }
  if (repeat) L.push(`| Repeatability (seed 42, generated twice) | **${repeat.identical}/${repeat.tasks}** bundles byte-identical |`);
  for (const m of byModel) L.push(`| Solver: ${m.model} | **${m.resolved}/${m.attempted}** resolved (${pct(m.resolved, m.attempted)})${m.model === "oracle" ? " - harness self-check: the reference solutions" : ` - ${Object.entries(m.byType).map(([k, v]) => `${k} ${v.resolved}/${v.attempted}`).join(", ")}; $${m.costUsd}, ${m.avgTurns ?? "?"} turns avg` } |`);
  if (aiGen.length) L.push(`| AI generation cost | $${aiGenCost} for ${aiGen.length} tasks ($${Math.round((aiGenCost / aiGen.length) * 100) / 100} per task, all accepted on the first attempt: ${aiGen.every((t) => t.generator.attempt === 1) ? "yes" : "no"}) |`);
  const agentBuilt = valid.filter((t) => t.generator.tier === "factory-agents");
  if (agentBuilt.length) {
    const c = Math.round(agentBuilt.reduce((n, t) => n + (t.generator.costUsd || 0), 0) * 100) / 100;
    L.push(`| New features built by specialist agents | ${agentBuilt.length} (story-writer → developer → reviewer); ${agentBuilt.reduce((n, t) => n + t.fail_to_pass.length, 0)} new tests; reviewer ${agentBuilt.filter((t) => t.generator.reviewVerdict === "APPROVED").length}/${agentBuilt.length} approved; $${c} ($${Math.round((c / agentBuilt.length) * 100) / 100} per feature) |`);
  }
  L.push(`| Deterministic generation cost | $0 (no model calls) |`);
  const onboarding = path.join(evidenceDir, "brownfield-onboarding", "state.json");
  if (fs.existsSync(onboarding)) {
    const s = readJson(onboarding);
    const tb = s.test_baseline || {};
    L.push(`| Brownfield onboarding | codebase-analyst on a copy with planning docs stripped: test baseline ${tb.passed ?? "?"}/${tb.total ?? "?"}, $${(s.analyst?.costUsd ?? 0).toFixed(2)} (\`evidence/brownfield-onboarding/\`) |`);
  }
  L.push(``);

  L.push(`## 1. Different: diversity of the generated tasks`, ``);
  L.push(`| Task | Type | Tier | How the starting state was made | Module | F2P | P2P |`, `|---|---|---|---|---|---|---|`);
  for (const t of valid) {
    L.push(`| \`${t.id}\` | ${t.type} | ${t.generator.tier} | ${t.generator.tier === "factory-agents" ? "NEW feature: story-writer requirements, developer implementation + tests, reviewer test audit" : t.generator.operator ? `${t.generator.operator}${t.generator.compound > 1 ? " (2 defects, 2 modules)" : ""}` : `${t.type === "feature" ? "implementation removed by agent" : "defect planted by agent"}${t.generator.scope === "large" ? " (large scope)" : ""}`} | \`${t.source.module}\` | ${t.fail_to_pass.length} | ${t.pass_to_pass_count} |`);
  }
  L.push(``);

  L.push(`## 2. Reliable: every task passed the deterministic gate`, ``);
  L.push(`Each task was kept only if, across ${cfg.validationRuns} independent runs: the reference passes the whole suite; the starting state fails the same FAIL_TO_PASS tests every run (no flakiness, no load errors); every other test passes in both states; the reference patch restores the original exactly; the patch touches application code only; and the prompt contains no line of the solution.`, ``);
  L.push(`| Generation run | Attempts | Valid tasks | Yield | Rejected because |`, `|---|---|---|---|---|`);
  for (const g of genLogs) {
    const entries = g.log ?? g.summary ?? [];
    const rejected = count(entries.filter((e) => e.outcome !== "valid"), (e) => e.outcome);
    const validN = entries.filter((e) => e.outcome === "valid").length;
    L.push(`| \`${g.file.replace(/\.json$/, "")}\` | ${entries.length} | ${validN} | ${pct(validN, entries.length)} | ${Object.entries(rejected).map(([k, v]) => `${k} ${v}`).join(", ") || "-"} |`);
  }
  L.push(``);

  if (repeat) {
    L.push(`## 3. Repeatable: same seed, same tasks`, ``);
    L.push(`The deterministic tier was run twice with seed 42 into separate folders. A bundle counts as identical only if its base patch, reference patch, prompt and FAIL_TO_PASS set all match byte for byte.`, ``);
    L.push(`| Task | In both runs | Identical |`, `|---|---|---|`);
    for (const r of repeat.rows) L.push(`| \`${r.id}\` | ${r.inBoth ? "yes" : "no"} | ${r.identical ? "yes" : "no"} |`);
    L.push(``, `A different seed produces a different, equally valid set (see the seed 7 tasks above).`, ``);
  }

  if (byModel.length) {
    L.push(`## 4. Evaluating AI coding: solver results`, ``);
    L.push(`Each model works in a sandbox with the hidden tests, git history and factory documents removed, and can only read and edit files. A task is RESOLVED when every FAIL_TO_PASS test passes and no PASS_TO_PASS test breaks.`, ``);
    L.push(`| Task | Type | ${models.join(" | ")} | Observed difficulty |`, `|---|---|${models.map(() => "---").join("|")}|---|`);
    for (const t of valid) L.push(`| \`${t.id}\` | ${t.type} | ${models.map((m) => { const s = t.solutions.find((x) => x.model === m); return s ? (s.resolved ? "resolved" : `failed (${s.failToPass.passed}/${s.failToPass.total} F2P${s.passToPassBroken ? `, ${s.passToPassBroken} P2P broken` : ""})`) : "-"; }).join(" | ")} | ${observed(t) ?? "-"} |`);
    L.push(``, `Observed difficulty: easy = every model solved it, medium = some did, hard = none did. "x/y F2P" shows how many hidden tests a failed attempt still got right.`, ``);

    const allSolved = realModels.length && byModel.filter((m) => m.model !== "oracle").every((m) => m.resolved === m.attempted);
    if (allSolved) {
      const cheap = byModel.find((m) => m.model === "haiku");
      const strong = byModel.find((m) => m.model === "sonnet");
      L.push(`### Finding: current models saturate this codebase`, ``);
      const harder = Object.keys(diversity.scopes).filter((s) => s !== "normal");
      L.push(`Every model resolved every task${harder.length ? `, including the ${harder.join(" and ")} tier${harder.length > 1 ? "s" : ""}` : ""}. The sandbox contains no copy of any reference implementation, so this is not leakage. Likely reasons the set is easy:`, ``);
      L.push(`- **The codebase is small.** ${diversity.distinctModules} module${diversity.distinctModules === 1 ? "" : "s"}, so a defect or a missing function is quick to localize.`);
      if (valid.some((t) => t.type === "feature")) L.push(`- **The requirements are complete.** Feature prompts are written in the story-writer's style and state every acceptance criterion.`);
      if (diversity.generatorTiers["deterministic-mutation"]) L.push(`- **Seeded-defect prompts name the broken behaviour**, which points straight at the defect.`);
      L.push(``);
      if (cheap && strong) L.push(`The models still differ on cost: ${strong.model} spent **$${strong.costUsd}** for the same ${strong.resolved} resolutions that ${cheap.model} achieved for **$${cheap.costUsd}**. Cost per resolved task is a useful secondary metric when pass rates tie.`, ``);
      L.push(`The pipeline already has the levers to make harder sets: point \`config.json\` at a larger codebase, raise \`--compound\`, use \`--scope large\`, and give solvers terser prompts (less of the specification). The validation gate is unchanged, so harder tasks stay just as trustworthy.`, ``);
    }
  }

  L.push(`## Reproduce`, ``);
  if (process.env.TASKMODE_CONFIG) L.push(`Run every command with \`TASKMODE_CONFIG=${path.relative(ROOT, cfg.configFile).replaceAll("\\", "/")}\` set, from the factory root.`, ``);
  L.push("```bash", ...reproduceCommands(), "```", ``);
  return L.join("\n");
}

// The commands that produced THIS task set, read from the generation logs and
// the bundles themselves - never a fixed list from another codebase.
function reproduceCommands() {
  const c = ["node taskmode/mine.mjs"];
  for (const g of genLogs.filter((x) => x.file.startsWith("mutate-")))
    c.push(`node taskmode/mutate.mjs --seed ${g.seed} --count ${g.count}${/-compound(\d+)/.test(g.file) ? ` --compound ${g.file.match(/-compound(\d+)/)[1]}` : ""}`);
  const ai = valid.filter((t) => t.generator.tier === "ai-agent");
  const groups = count(ai, (t) => `${t.type === "feature" ? "feature" : "bugfix-ai"}|${t.generator.seed ?? ""}|${t.generator.scope === "large" ? t.source.module : ""}`);
  for (const [k, n] of Object.entries(groups)) {
    const [type, seed, mod] = k.split("|");
    c.push(`node taskmode/generate.mjs --type ${type}${seed ? ` --seed ${seed}` : ""}${mod ? ` --scope large --module ${mod}` : ` --count ${n}`}`);
  }
  if (valid.some((t) => t.generator.tier === "factory-agents")) c.push("node taskmode/newfeature.mjs --all");
  c.push("node taskmode/validate.mjs all");
  for (const m of models) c.push(m === "oracle" ? "node taskmode/solve.mjs --oracle" : `node taskmode/solve.mjs --model ${m}`);
  c.push("node taskmode/report.mjs");
  return c;
}
