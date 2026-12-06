// Writes a task bundle: the portable, self-describing unit a solver is given.
//
//   tasks/<id>/
//     task.json        metadata: type, generator, source commit, module, difficulty,
//                      FAIL_TO_PASS / PASS_TO_PASS (filled in by validation)
//     PROMPT.md        what the solver reads - requirements, never the answer
//     base.patch       reference commit -> starting state (application code only)
//     reference.patch  starting state -> reference (the reference solution)
//     validation.json  the deterministic gate's verdict (see validate.mjs)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { writeJson, readJson } from "./lib.mjs";

export function taskId(type, module, patch) {
  const slug = module.replace(/^src\//, "").replace(/\.(tsx?|mjs)$/, "").replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase();
  const h = crypto.createHash("sha256").update(patch).digest("hex").slice(0, 6);
  return `${type}-${slug}-${h}`;
}

/** Reverse a unified diff produced by `git diff` (swap sides) - the reference patch. */
export function reversePatch(patch) {
  const out = [];
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = line.match(/^diff --git a\/(\S+) b\/(\S+)$/);
      out.push(m ? `diff --git a/${m[2]} b/${m[1]}` : line);
    } else if (line.startsWith("--- ")) out.push("+++ " + line.slice(4).replace(/^a\//, "b/"));
    else if (line.startsWith("+++ ")) out.push("--- " + line.slice(4).replace(/^b\//, "a/"));
    else if (line.startsWith("@@")) {
      out.push(line.replace(/^@@ -(\S+) \+(\S+) @@/, "@@ -$2 +$1 @@"));
    } else if (line.startsWith("+")) out.push("-" + line.slice(1));
    else if (line.startsWith("-")) out.push("+" + line.slice(1));
    else out.push(line);
  }
  // Within each hunk, git expects "---"/"+++" header order: fix the swapped header lines.
  for (let i = 0; i < out.length - 1; i++) {
    if (out[i].startsWith("+++ ") && out[i + 1].startsWith("--- ")) [out[i], out[i + 1]] = [out[i + 1], out[i]];
  }
  return out.join("\n");
}

export function writeBundle(tasksDir, { id, meta, prompt, basePatch }) {
  const dir = path.join(tasksDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "base.patch"), basePatch);
  fs.writeFileSync(path.join(dir, "reference.patch"), reversePatch(basePatch));
  fs.writeFileSync(path.join(dir, "PROMPT.md"), prompt.trim() + "\n");
  writeJson(path.join(dir, "task.json"), { id, ...meta });
  return dir;
}

/** Fold the validation verdict into task.json so the bundle is self-describing. */
export function finalizeBundle(dir, validation) {
  const t = readJson(path.join(dir, "task.json"));
  t.status = validation.valid ? "valid" : "invalid";
  t.fail_to_pass = validation.failToPass;
  t.pass_to_pass_count = validation.passToPassCount;
  t.hidden_test_files = validation.hiddenTestFiles;
  t.difficulty = t.difficulty || difficultyOf(validation);
  writeJson(path.join(dir, "task.json"), t);
  return t;
}

function difficultyOf(v) {
  // An up-front ESTIMATE only: more files touched and fewer failing tests (less
  // signal to localize the problem) make a task harder. The benchmark replaces
  // it with difficulty observed from solver pass rates (see report.mjs).
  const score = v.changedFiles.length * 2 + (v.failToPass.length <= 2 ? 1 : 0);
  return score >= 4 ? "hard" : score >= 3 ? "medium" : "easy";
}
