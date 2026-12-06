// Stage 2a - GENERATE (deterministic tier): seeded bug-fix tasks.
// Plants ONE realistic defect in a candidate module, keeps it only if the
// existing tests notice it, and writes a task bundle. Same seed => same tasks.
// No AI involved, so this tier is fully reproducible and costs nothing.
//
//   node taskmode/mutate.mjs --seed 42 --count 5
import fs from "node:fs";
import path from "node:path";
import { loadConfig, readJson, worktree, resetWorktree, runTests, diff, rng, shuffle, TASKMODE } from "./lib.mjs";
import { taskId, writeBundle, finalizeBundle } from "./bundle.mjs";
import { validateTask, referenceResults } from "./validate.mjs";

// Each operator models a mistake developers really make. `re` must match
// inside one source line; `to` is the replacement.
const OPERATORS = [
  { name: "inverted-equality", why: "an equality check was inverted", re: / === /, to: " !== " },
  { name: "inverted-inequality", why: "an inequality check was inverted", re: / !== /, to: " === " },
  { name: "off-by-one-boundary", why: "a boundary comparison is off by one", re: / (<=|>=) /, to: (m) => (m.trim() === "<=" ? " < " : " > ") },
  { name: "strict-boundary", why: "a strict comparison became inclusive", re: / (<|>) (?=[\w(])/, to: (m) => ` ${m.trim()}= ` },
  { name: "and-or-swap", why: "a logical AND/OR was swapped", re: / && | \|\| /, to: (m) => (m.includes("&&") ? " || " : " && ") },
  { name: "dropped-negation", why: "a negation was dropped from a condition", re: /\(!(?=[\w(.])/, to: "(" },
  { name: "flipped-boolean", why: "a boolean result was flipped", re: /\b(return|:) (true|false)\b/, to: (m) => m.replace(/true|false/, (b) => (b === "true" ? "false" : "true")) },
  { name: "wrong-status-code", why: "an HTTP status code is wrong", re: /\b(status:\s*|\bstatus\(|,\s*)(401|403|404|409|201|400)\b/, to: (m) => m.replace(/\d{3}$/, (c) => ({ 401: "403", 403: "401", 404: "400", 409: "400", 201: "200", 400: "422" })[c]) },
  { name: "dropped-guard", why: "a guard clause was removed", re: /^\s*if \(.+\) (return|throw)\b.*;\s*$/, to: null },
  { name: "dropped-await", why: "an await was dropped", re: /\bawait (?=[\w.]+\()/, to: "" },
];
// Extra operators for C-like languages that compare with == (Go, Java, C#, Kotlin...).
// Kept separate so the TypeScript/JavaScript list - and every seed's tasks - stays unchanged.
const C_LIKE_DOUBLE_EQ = [
  { name: "inverted-eq", why: "an equality check was inverted", re: / == (?!=)/, to: " != " },
  { name: "inverted-neq", why: "an inequality check was inverted", re: / != (?!=)/, to: " == " },
];
// Python: the same classes of mistake, in Python's syntax.
const PYTHON = [
  { name: "inverted-equality", why: "an equality check was inverted", re: / == /, to: " != " },
  { name: "inverted-inequality", why: "an inequality check was inverted", re: / != /, to: " == " },
  { name: "off-by-one-boundary", why: "a boundary comparison is off by one", re: / (<=|>=) /, to: (m) => (m.trim() === "<=" ? " < " : " > ") },
  { name: "strict-boundary", why: "a strict comparison became inclusive", re: / (<|>) (?=[\w(])/, to: (m) => ` ${m.trim()}= ` },
  { name: "and-or-swap", why: "a logical and/or was swapped", re: / and | or /, to: (m) => (m.includes("and") ? " or " : " and ") },
  { name: "dropped-negation", why: "a negation was dropped from a condition", re: /\b(if|while|elif) not /, to: (m) => `${m.split(" ")[0]} ` },
  { name: "flipped-boolean", why: "a boolean result was flipped", re: /\breturn (True|False)\b/, to: (m) => m.replace(/True|False/, (b) => (b === "True" ? "False" : "True")) },
  { name: "inverted-none-check", why: "a None check was inverted", re: / is (not )?None\b/, to: (m) => (m.includes("not") ? " is None" : " is not None") },
  { name: "dropped-guard", why: "a guard clause was removed", re: /^\s*if .+:\s*(return|raise)\b.*$/, to: null },
  { name: "dropped-guard-block", why: "a guard clause was removed", re: /^\s*if [^#]+:\s*$/, to: null, span: 2, next: /^\s+(raise|return)\b[^\n]*$/ },
];
const familyOps = (profile) =>
  profile.family === "python" ? PYTHON
  : ["typescript", "javascript"].includes(profile.language) ? OPERATORS
  : [...OPERATORS.filter((o) => !["inverted-equality", "inverted-inequality", "dropped-await"].includes(o.name)), ...C_LIKE_DOUBLE_EQ];

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith("--") ? [...a, [v.slice(2), arr[i + 1]]] : a), []));
const seed = Number(args.seed ?? 42);
const count = Number(args.count ?? 5);
const cfg = loadConfig();
if (args.out) cfg.tasksDir = path.resolve(args.out);
const mined = readJson(cfg.candidatesFile);
const ref = referenceResults(cfg, cfg.validationRuns);
const dir = worktree(cfg, "mutate");

// Enumerate every mutation site in every eligible module. Placeholder modules
// (not-implemented stubs) carry no behaviour worth breaking.
const OPS = familyOps(cfg.profile);
const isPlaceholder = (code) => /NOT_IMPLEMENTED|NotImplementedError|not implemented|Placeholder only/i.test(code);
const eligible = mined.candidates.filter((c) => c.logicLines >= 10 && !/placeholder/i.test(c.module) && !isPlaceholder(fs.readFileSync(path.join(dir, c.module), "utf8")));
const sites = [];
for (const c of eligible) {
  const lines = fs.readFileSync(path.join(dir, c.module), "utf8").split("\n");
  let inDoc = false;
  lines.forEach((line, i) => {
    const t = line.trim();
    if (cfg.profile.family === "python") {
      const quotes = (t.match(/"""|'''/g) || []).length;
      if (inDoc || (quotes && t.startsWith('"""')) || (quotes && t.startsWith("'''"))) { if (quotes % 2 === 1) inDoc = !inDoc; return; }
      if (!t || t.startsWith("#") || /^(import|from)\s/.test(t)) return;
    } else if (!t || t.startsWith("//") || t.startsWith("*") || t.startsWith("import ") || /^export (type|interface)\b/.test(t)) return;
    for (const op of OPS) {
      if (!op.re.test(line)) continue;
      if (op.next && !op.next.test(lines[i + 1] ?? "")) continue;
      sites.push({ module: c.module, area: c.area, line: i, op: op.name });
    }
  });
}

// Seeded order, then round-robin over operators so the batch is varied, and
// at most one task per module so it covers different parts of the codebase.
const rand = rng(seed);
const byOp = new Map(OPS.map((o) => [o.name, shuffle(sites.filter((s) => s.op === o.name), rand)]));
const opOrder = shuffle(OPS.map((o) => o.name), rand);
const usedModules = new Set();
const made = [];
const log = [];
let attempts = 0;
// --compound k plants k defects in k different modules in ONE task: the solver
// must locate and fix all of them (a harder, multi-location task).
const compound = Math.max(1, Number(args.compound ?? 1));
let opCursor = 0;
function nextSite(exclude) {
  for (let tries = 0; tries < opOrder.length; tries++) {
    const q = byOp.get(opOrder[opCursor++ % opOrder.length]);
    while (q.length) {
      const s = q.shift();
      if (!usedModules.has(s.module) && !exclude.has(s.module)) return s;
    }
  }
  return null;
}
while (made.length < count && [...byOp.values()].some((q) => q.length)) {
  const picked = [];
  const taken = new Set();
  while (picked.length < compound) {
    const s = nextSite(taken);
    if (!s) break;
    picked.push(s);
    taken.add(s.module);
  }
  if (picked.length < compound) break;
  attempts++;
  resetWorktree(cfg, dir);
  for (const site of picked) {
    const op = OPS.find((o) => o.name === site.op);
    const file = path.join(dir, site.module);
    const lines = fs.readFileSync(file, "utf8").split("\n");
    const before = lines[site.line];
    if (op.to === null) lines.splice(site.line, op.span || 1);
    else lines[site.line] = before.replace(op.re, typeof op.to === "function" ? (m) => op.to(m) : op.to);
    fs.writeFileSync(file, lines.join("\n"));
  }
  const modules = picked.map((s) => s.module);
  const patch = diff(dir, modules);
  if (!patch.trim() || (compound > 1 && new Set([...patch.matchAll(/^diff --git a\/(\S+)/gm)].map((m) => m[1])).size < compound)) continue;

  // Quick screen: one run. Only survivors pay for full N-run validation.
  const quick = runTests(cfg, dir);
  const failing = [...quick.byId].filter(([, s]) => s !== "passed").map(([id]) => id);
  const loadBreak = failing.some((id) => id.endsWith("<file failed to load>"));
  const failFiles = new Set(failing.map((id) => id.split(" > ")[0]));
  const outcome = quick.failedToRun ? "suite-did-not-run" : !failing.length ? "not-observable" : loadBreak ? "load-break"
    : failing.length > ref.tests * 0.25 ? "too-broad" : compound > 1 && failFiles.size < 2 ? "defects-not-separately-observable" : null;
  if (outcome) {
    log.push({ sites: picked, outcome, failing: failing.length });
    continue;
  }

  const site = picked[0];
  const ops = picked.map((s) => s.op);
  const type = compound > 1 ? "bugfix-compound" : "bugfix";
  const id = taskId(type, compound > 1 ? modules.join("+") : site.module, patch);
  const bundleDir = writeBundle(cfg.tasksDir, {
    id,
    basePatch: patch,
    prompt: bugReport({ areas: [...new Set(picked.map((s) => s.area))], failing, compound }),
    meta: {
      type: "bugfix",
      generator: compound > 1
        ? { tier: "deterministic-mutation", operator: ops.join("+"), compound, seed }
        : { tier: "deterministic-mutation", operator: ops[0], seed },
      source: compound > 1
        ? { repo: cfg.repoName, commit: ref.ref, module: modules.join(" + "), modules, area: [...new Set(picked.map((s) => s.area))].join("+") }
        : { repo: cfg.repoName, commit: ref.ref, module: site.module, area: site.area },
      createdAt: new Date().toISOString(),
    },
  });
  resetWorktree(cfg, dir);
  const v = validateTask(cfg, bundleDir);
  const t = finalizeBundle(bundleDir, v);
  log.push({ sites: picked, outcome: v.valid ? "valid" : "invalid", id, reasons: v.reasons, failToPass: v.failToPass.length });
  if (v.valid) {
    made.push(t);
    for (const m of modules) usedModules.add(m);
    console.log(`VALID   ${id}  (${ops.join("+")}, ${modules.join(" + ")}, f2p=${v.failToPass.length})`);
  } else {
    fs.rmSync(bundleDir, { recursive: true, force: true });
    console.log(`reject  ${modules.join(" + ")} ${ops.join("+")} - ${v.reasons.join("; ")}`);
  }
}
resetWorktree(cfg, dir);
fs.mkdirSync(cfg.runsDir, { recursive: true });
fs.writeFileSync(path.join(cfg.runsDir, `mutate-seed${seed}${compound > 1 ? `-compound${compound}` : ""}.json`), JSON.stringify({ seed, count, attempts, sites: sites.length, made: made.map((t) => t.id), log }, null, 2));
console.log(`seed ${seed}: ${made.length}/${count} valid tasks from ${attempts} attempts (${sites.length} candidate sites)`);

// The deterministic tier's statement: symptoms only (behaviours that no longer
// hold), never the file, line or fix. The AI tier rewrites these into fuller
// bug reports later.
function bugReport({ areas, failing, compound }) {
  const behaviours = [...new Set(failing.map((id) => id.split(" > ").slice(1).join(" > ")))].slice(0, 8);
  const where = areas.length > 1 ? `the ${areas.slice(0, -1).join(", ")} and ${areas.at(-1)} areas` : `the ${areas[0]} area`;
  return `# Bug: regression in ${where} of ${cfg.productName ?? cfg.repoName.charAt(0).toUpperCase() + cfg.repoName.slice(1)}

**Product:** ${cfg.repoDescription}

## What is wrong
A recent change broke behaviour in ${areas.length > 1 ? `the ${areas.map((a) => `**${a}**`).join(" and ")} areas` : `the **${areas[0]}** area`}. These expected behaviours no longer hold:

${behaviours.map((b) => `- ${b}`).join("\n")}

## Expected
All of the behaviours above work again, and nothing else changes.

## Rules
- Fix the application code${cfg.srcPrefixes.filter(Boolean).length ? ` under ${cfg.srcPrefixes.filter(Boolean).map((p) => `\`${p}\``).join(" or ")}` : ""}. Do not add, edit or delete tests.
- Keep public function signatures and exported types as they are.
${compound > 1 ? "" : "- The fix is small: think about which condition, comparison or return value is wrong.\n"}`;
}
