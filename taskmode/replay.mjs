// Replay a solver's saved patch against a task and list the hidden tests it
// failed - for auditing whether a failure is the model's or the task's
// (an under-specified statement).
//
//   node taskmode/replay.mjs <task-id> <model>
import fs from "node:fs";
import path from "node:path";
import { loadConfig, worktree, resetWorktree, applyPatch, runTests, readJson } from "./lib.mjs";

const [id, model] = process.argv.slice(2);
if (!id || !model) { console.error("usage: node taskmode/replay.mjs <task-id> <model>"); process.exit(1); }
const cfg = loadConfig();
const taskDir = path.join(cfg.tasksDir, id);
const task = readJson(path.join(taskDir, "task.json"));
const dir = worktree(cfg, "replay");
applyPatch(dir, path.join(taskDir, task.layout === "additive" ? "tests.patch" : "base.patch"));
const patch = path.join(taskDir, "solutions", `${model}.patch`);
if (fs.statSync(patch).size) applyPatch(dir, patch);
const run = runTests(cfg, dir);
resetWorktree(cfg, dir);
const failed = task.fail_to_pass.filter((t) => run.byId.get(t) !== "passed");
console.log(`${model} on ${id}: ${task.fail_to_pass.length - failed.length}/${task.fail_to_pass.length} hidden tests pass`);
for (const t of failed) console.log(`  FAILED ${t}`);
