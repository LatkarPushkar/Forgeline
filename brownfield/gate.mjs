// Pure pieces of the brownfield integration gate (used by change.mjs), kept
// apart so they can be tested without running any agent.
import fs from "node:fs";
import path from "node:path";
import { sh } from "../taskmode/lib.mjs";

// The lines a change added or modified, per source file, against `base`
// (new or untracked files: every line).
export function changedLines(repo, base, files, untracked = []) {
  const git = (args) => sh("git", args, { cwd: repo });
  const out = {};
  for (const f of files) {
    if (untracked.includes(f) || git(["cat-file", "-e", `${base}:${f}`]).status !== 0) {
      const full = path.join(repo, f);
      const n = fs.existsSync(full) ? fs.readFileSync(full, "utf8").split("\n").length : 0;
      out[f] = Array.from({ length: n }, (_, i) => i + 1);
      continue;
    }
    const ls = [];
    for (const m of git(["diff", "-U0", "--no-color", base, "--", f]).stdout.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) {
      const start = Number(m[1]), count = m[2] === undefined ? 1 : Number(m[2]);
      for (let l = start; l < start + count; l++) ls.push(l);
    }
    if (ls.length) out[f] = ls;
  }
  return out;
}

// The coverage verdict. `cov` is coverageFor()'s result; `changed` is
// changedLines(); `baseline` is the total % before the change (or null when it
// could not be measured); `waived` is a human's recorded reason, if any.
//  - not measurable -> FAIL, unless waived
//  - >= min % of the changed executable lines covered (lines the tool can
//    execute; comments and blank lines are neither covered nor missed); a changed
//    source file no test loads at all counts as entirely uncovered
//  - the total may not fall below min(baseline, min)
export function judgeCoverage(cov, changed, { min = 90, baseline = null, waived = null } = {}) {
  if (!cov.files) {
    const why = `not measured (${cov.tool}${cov.error ? ": " + cov.error : ""})`;
    if (waived) return { ok: true, waived, summary: `${why}, waived by a human: ${waived}`, uncovered: {} };
    return { ok: false, summary: `${why}. Configure a coverage tool in .factory/project.json (vitest, jest, pytest-cov, coverage.py or go) and install it, or have a human record "coverage": { "waived": "<reason>" } there`, uncovered: {} };
  }
  let hit = 0, all = 0;
  const uncovered = {};
  for (const [f, ls] of Object.entries(changed)) {
    const fl = cov.lines?.[f];
    if (!fl) {
      if (ls.length) { all += ls.length; uncovered[f] = "not loaded by any test"; }
      continue;
    }
    const cs = new Set(fl.covered), ms = new Set(fl.missed);
    const miss = ls.filter((l) => ms.has(l));
    hit += ls.filter((l) => cs.has(l)).length;
    all += ls.filter((l) => cs.has(l) || ms.has(l)).length;
    if (miss.length) uncovered[f] = miss;
  }
  const changedPct = all ? Math.round((1000 * hit) / all) / 10 : 100;
  const floor = typeof baseline === "number" ? Math.min(baseline, min) : null;
  const totalOk = floor === null || typeof cov.total !== "number" || cov.total + 0.05 >= floor;
  const ok = changedPct >= min && totalOk;
  const summary = `${changedPct}% of ${all} changed executable lines (min ${min}%), total ${cov.total ?? "?"}% (baseline ${baseline ?? "not measured"}%${floor !== null ? `, floor ${floor}%` : ""})${totalOk ? "" : " - TOTAL FELL BELOW THE FLOOR"}`;
  return { ok, changedPct, changedLines: all, total: cov.total, baseline, files: cov.files, summary, uncovered };
}
