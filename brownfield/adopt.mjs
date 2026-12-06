// Brownfield onboarding, scripted: the non-interactive version of the
// orchestrator's BROWNFIELD MODE steps B1-B2 (see .claude/skills/factory/SKILL.md).
//
//   node brownfield/adopt.mjs <path-or-git-url> [slug] [--out <dir>] [--agent <file>] [--strip a,b,c]
//
// B1 Import  - clone a COPY into output/<slug> (the origin is never pushed to:
//              its remote is renamed "upstream").
// B2 Analyze - run the factory's codebase-analyst agent on the copy and split
//              its document into the files a greenfield run would have produced:
//              .factory/analysis.md, requirements.md, spec.md, test-baseline.json
//              and a state.json with origin.type = "brownfield".
// Graph      - a deterministic knowledge graph of the repo (brownfield/graph.mjs),
//              built before the analyst (to orient it) and after (to link the
//              reconstructed requirements): .factory/knowledge-graph.{md,html,json}.
// Checkpoint B (human approval of the baseline) stays with the orchestrator.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sh, claude } from "../taskmode/lib.mjs";
import { detectProfile } from "../taskmode/profile.mjs";
import { writeGraph, summaryLine } from "./graph.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flag = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv.splice(i, 2)[1] : null; };
const outRoot = path.resolve(flag("out") ?? path.join(ROOT, "output"));
const agentFile = path.resolve(flag("agent") ?? path.join(ROOT, ".claude", "agents", "codebase-analyst.md"));
const flagStrip = flag("strip");
const [source, slugArg] = argv;
if (!source) {
  console.error("usage: node brownfield/adopt.mjs <path-or-git-url> [slug] [--out <dir>] [--agent <file>] [--strip a,b,c]");
  process.exit(1);
}
if (!fs.existsSync(agentFile)) {
  console.error(`codebase-analyst agent not found at ${agentFile} - apply docs/patches/brownfield-adopt-and-task-mode.patch first`);
  process.exit(1);
}
const slug = (slugArg ?? path.basename(source).replace(/\.git$/, "")).toLowerCase().replace(/[^a-z0-9-]+/g, "-");
const dir = path.join(outRoot, slug);
if (fs.existsSync(dir)) {
  console.error(`${dir} already exists - choose another slug`);
  process.exit(1);
}

// B1 - import a copy.
fs.mkdirSync(outRoot, { recursive: true });
const isGitDir = fs.existsSync(path.join(source, ".git"));
if (/^(https?:|git@|ssh:)/.test(source) || isGitDir) {
  sh("git", ["clone", "-q", ...(isGitDir ? ["--no-hardlinks"] : []), source, dir], { check: true });
  sh("git", ["remote", "rename", "origin", "upstream"], { cwd: dir });
} else {
  fs.cpSync(source, dir, { recursive: true, filter: (p) => !/[\\/](node_modules|\.git)([\\/]|$)/.test(p) });
  sh("git", ["init", "-q"], { cwd: dir, check: true });
  sh("git", ["add", "-A"], { cwd: dir, check: true });
  sh("git", ["-c", "user.name=software-factory", "-c", "user.email=factory@example.invalid", "commit", "-qm", "import"], { cwd: dir, check: true });
}
// --strip a,b,c removes paths from the imported copy before analysis (used to
// make a factory-built repo look foreign: no factory-written docs to read).
const strip = (flagStrip ?? "").split(",").map((s) => s.trim()).filter(Boolean);
if (strip.length) {
  for (const p of strip) {
    // Only ever inside the imported copy, and never its git history.
    const target = path.resolve(dir, p);
    if (!target.startsWith(dir + path.sep) || path.relative(dir, target).split(path.sep)[0] === ".git") {
      console.error(`--strip ${p}: not a path inside the imported copy`);
      process.exit(1);
    }
    fs.rmSync(target, { recursive: true, force: true });
  }
  sh("git", ["add", "-A"], { cwd: dir, check: true });
  sh("git", ["-c", "user.name=software-factory", "-c", "user.email=factory@example.invalid", "commit", "-qm", `strip ${strip.join(", ")}`], { cwd: dir });
  console.log(`stripped: ${strip.join(", ")}`);
}
const head = sh("git", ["rev-parse", "HEAD"], { cwd: dir, check: true }).stdout.trim();
console.log(`imported ${source} -> ${dir} @ ${head.slice(0, 7)}`);

// Knowledge graph, pass 1 (structure only, no model calls): files, imports,
// exported symbols, routes, test links, churn. The analyst orients with it.
const factoryDir = path.join(dir, ".factory");
fs.mkdirSync(factoryDir, { recursive: true });
let graph = writeGraph(dir);
console.log(`knowledge graph: ${summaryLine(graph)}`);

// B2 - analyze with the factory's codebase-analyst agent.
const t0 = Date.now();
const res = claude(
  `REPO DIR: ${dir}\nORIGIN: ${source}\nCHANGE REQUEST: (none - onboarding only)\n\nKNOWLEDGE GRAPH: a deterministic map of this repo (module map, routes, hubs, which tests cover which file, import cycles, untested files) is at .factory/knowledge-graph.md. Read it first to orient, then verify everything against the code itself.\n\nAnalyze this codebase following your instructions and return the single document in your output format.`,
  { cwd: dir, model: "opus", tools: ["Read", "Glob", "Grep", "Bash"], agentFile, maxBudgetUsd: 6, timeoutMs: 40 * 60 * 1000 },
);
if (res.is_error) {
  console.error(`codebase-analyst failed: ${String(res.result).slice(0, 400)}`);
  process.exit(1);
}
const doc = String(res.result);
const sectionOf = (n) => {
  const m = doc.match(new RegExp(`^## ${n}\\.[^\\n]*\\n([\\s\\S]*?)(?=^## \\d+\\.|$(?![\\s\\S]))`, "m"));
  return m ? m[0].trim() : "";
};
fs.writeFileSync(path.join(factoryDir, "brownfield-analysis-full.md"), doc);
fs.writeFileSync(path.join(factoryDir, "analysis.md"), [`# Brownfield Analysis: ${slug}`, sectionOf(1), sectionOf(2), sectionOf(6), sectionOf(7)].join("\n\n") + "\n");
fs.writeFileSync(path.join(factoryDir, "requirements.md"), `# Requirements (reconstructed): ${slug}\n\n${sectionOf(3)}\n`);
fs.writeFileSync(path.join(factoryDir, "spec.md"), `# Technical Specification (baseline): ${slug}\n\n${sectionOf(4)}\n`);
const jsonBlock = sectionOf(5).match(/```json\s*([\s\S]*?)```/);
let baseline = null;
try { baseline = jsonBlock ? JSON.parse(jsonBlock[1]) : null; } catch { baseline = null; }
fs.writeFileSync(path.join(factoryDir, "test-baseline.json"), JSON.stringify(baseline ?? { unparsed: sectionOf(5) }, null, 2) + "\n");
// The project profile: the analyst's findings over deterministic detection.
// Every later step (task mode, the change flow's gates, QA) reads it.
const profile = { ...detectProfile(dir), ...(baseline?.profile || {}) };
profile.source = baseline?.profile ? "codebase-analyst" : "detected";
fs.writeFileSync(path.join(factoryDir, "project.json"), JSON.stringify(profile, null, 2) + "\n");
console.log(`profile (${profile.source}): ${profile.language}, tests via ${profile.test?.runner}, src ${JSON.stringify(profile.srcDirs)}, deployable ${profile.deployable}`);
// Knowledge graph, pass 2: link the reconstructed requirements (FR -> files and
// tests) and the unbuilt features, with the analyst's profile applied.
graph = writeGraph(dir);
console.log(`knowledge graph: ${summaryLine(graph)} -> .factory/knowledge-graph.{md,html,json}`);
// The agent may not keep a changed lockfile (its rules say so); restore any.
for (const lock of ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "poetry.lock"]) {
  if (fs.existsSync(path.join(dir, lock))) sh("git", ["checkout", "--", lock], { cwd: dir });
}
const state = {
  project_name: slug,
  origin: { type: "brownfield", source, commit: head },
  analysis: "file:.factory/analysis.md",
  requirements: "file:.factory/requirements.md",
  tech_spec: "file:.factory/spec.md",
  knowledge_graph: { file: ".factory/knowledge-graph.md", explorer: ".factory/knowledge-graph.html", commit: graph.commit, stats: graph.insights.stats },
  test_baseline: baseline,
  approvals: { baseline: false },
  phase_completed: "analyzed",
  next: "Checkpoint B: a human approves the reconstructed baseline (orchestrator), then change requests or task mode",
  analyst: { costUsd: res.total_cost_usd ?? null, turns: res.num_turns ?? null, durationMs: Date.now() - t0 },
  updatedAt: new Date().toISOString(),
};
fs.writeFileSync(path.join(factoryDir, "state.json"), JSON.stringify(state, null, 2) + "\n");
console.log(`analyzed: ${(doc.match(/FR-\d+\.\d+/g) ?? []).length} FR references, baseline ${baseline ? `${baseline.passed}/${baseline.total} passing` : "not parsed"}, $${(res.total_cost_usd ?? 0).toFixed(2)}`);
console.log(`next: approve the baseline at Checkpoint B (/factory adopt continues there), then change requests or /factory tasks ${slug}`);
