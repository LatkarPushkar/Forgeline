# Forgeline Task Factory: Innodata AI Hackathon, Track 1

![Forgeline](docs/brand/forgeline-logo-wide.png)

An automated pipeline that reads **pallets/click** at a real release commit and produces validated
**feature-development** task packages in the **Harbor 0.25** format. Each package contains a requirement
document, a reference solution, hidden tests with `fail_to_pass.json` / `pass_to_pass.json`, a
Dockerfile and `task.toml`. No task is hand-written. The specialised agents of **Forgeline**, an AI
software factory, write the requirements, the implementation and the tests, and audit them. A
deterministic gate then decides which tasks are kept.

| | |
|---|---|
| Repository | [pallets/click](https://github.com/pallets/click) (Python, pytest), BSD-3-Clause |
| Base commit | `cf19179e8e2fd54c601378cec9e0d21bb12b6fb1`, release tag **8.5.1** |
| Base suite in the task environment | 2434 passed, 0 failed, 25 skipped (Linux container, offline) |
| Sample output | 7 feature tasks in [`out/tasks/`](out/tasks/), the evidence in [`out/REPORT.md`](out/REPORT.md) |
| Harbor results | **7/7** tasks: nop = 0.0 and oracle = 1.0 on every package |
| Gate | 7/7 valid, 3 identical runs each, offline in the task image; 17–70 FAIL_TO_PASS and ~2435 PASS_TO_PASS tests per task |
| Mutation testing | 89 of 105 mutants of the reference solutions killed (85%) |
| Generation cost | about $14 of Claude usage for the 7 builds (about $2 per task) |
| Technical explanation | [docs/track1/TECHNICAL.md](docs/track1/TECHNICAL.md) |

## Quick start

Requirements:

- Docker running.
- Python 3.11 or newer, and Git.
- [Claude Code](https://www.npmjs.com/package/@anthropic-ai/claude-code), signed in or with `ANTHROPIC_API_KEY` set. Only needed to *generate* tasks; verifying them needs no model.

```bash
python -m venv .venv
.venv/bin/pip install -r pipeline/requirements.txt        # Windows: .venv\Scripts\pip
```

**Verify the shipped tasks** (Docker and Harbor only, no model calls). This runs the official matrix
on every package:

```bash
harbor run -p out/tasks/click-feature-duration-param-type -a nop    -k 1 -o jobs --no-delete -y   # expect reward 0.0
harbor run -p out/tasks/click-feature-duration-param-type -a oracle -k 1 -o jobs --no-delete -y   # expect reward 1.0
python pipeline/verify_tasks.py                                                                 # all tasks, both checks, one table
```

**Generate tasks from scratch** (end to end):

```bash
python pipeline/forgeline_tf.py all --count 5 --spare 2
```

Each stage can also be run on its own: `baseline`, `propose`, `build`, `validate`, `repair`, `export`,
`harbor`, `mutate`, `report`. Stages take feature ids to limit them, for example
`python pipeline/forgeline_tf.py validate duration-param-type`. Set `FORGELINE_OUT=demo-out` to write a
run to another folder without touching the shipped evidence.

On Windows, if application-control policy blocks `harbor.exe`, use `python pipeline/hb.py` in its place.
The pipeline does this automatically.

## The pipeline

```
 pallets/click @ 8.5.1 ──► 1 BASELINE ──► 2 PROPOSE ──► 3 BUILD (per feature, parallel) ──► 4 VALIDATE ──► 5 REPAIR ──► 6 EXPORT ──► 7 HARBOR ──► 8 MUTATE ──► 9 REPORT
                          suite green    proposer        story-writer → instruction.md     Docker, ×3     1 round     Harbor 0.25  nop = 0.0   kill rate   REPORT.md
                          in Docker      (Opus) → 12     developer → src/ + tests           F2P / P2P      on gate     package      oracle =1.0              results.json
                                         → pick 7        reviewer → test audit (+1 fix)      leak check     failures
```

1. **Baseline.** Clone click, check out the release tag, install it, and run its own pytest suite on
   the host and in the task's Docker image. Every passing test becomes the regression set.
2. **Propose.** A product-analyst agent (Claude Opus) reads the code and proposes 12 new features. It
   is shown upstream's commits and unreleased changelog since the tag, so it avoids anything already
   done. The pipeline then picks a maximally different set by greedy selection on behaviour area,
   module and kind of interaction.
3. **Build.** Each feature gets its own git worktree, and Forgeline's agents work in it:
   - The **story-writer** writes `instruction.md`: user story, numbered acceptance criteria, exact
     public interface and examples, without implementation.
   - The **developer** implements the feature in `src/click/` and writes the feature tests in one new
     file.
   - The **reviewer** audits the tests adversarially: every test must trace to a stated criterion and
     be able to fail. If it requests changes, there is one fix round.
4. **Validate.** A deterministic gate runs inside the task's own Docker image, offline, 3 independent
   times. It checks that:
   - the new tests fail on the base commit and pass with the solution;
   - every regression test passes in both states;
   - the results are identical across runs;
   - the patch touches `src/` only;
   - `instruction.md` contains no line of the solution (signatures are allowed).
5. **Repair.** A task that breaks a regression test goes back to the developer once, with the gate's
   exact failures, and is then validated again.
6. **Export.** The Harbor package is written: `instruction.md`, `task.toml` (repo, `base_commit`,
   licence), `environment/Dockerfile`, `solution/solve.sh` + `solution.patch`, and `tests/test.sh` +
   `grade.py` + `fail_to_pass.json` + `pass_to_pass.json` + the hidden test file.
7. **Harbor.** Runs `harbor run -a nop` (expected 0.0) and `harbor run -a oracle` (expected 1.0) on
   every package.
8. **Mutate.** Breaks the reference solution one changed line at a time (12 operators) and records
   whether the feature tests catch it.
9. **Report.** Writes `out/REPORT.md` and `out/results.json`.

## Reward

`tests/test.sh` restores the repository's own tests to the base commit, adds the hidden feature tests
and runs the whole suite with pytest. `grade.py` then computes the reward:

- if any `pass_to_pass` test fails, the reward is **0.0**;
- otherwise it is the share of `fail_to_pass` tests that pass, so **1.0** when all pass.

## Repository layout

| Path | What it is |
|---|---|
| `pipeline/forgeline_tf.py` | The task factory, all stages |
| `pipeline/templates/` | Dockerfile, `solve.sh`, `test.sh`, `grade.py` used in every package |
| `pipeline/verify_tasks.py` | Re-runs nop and oracle on every package |
| `pipeline/hb.py` | Runs the Harbor CLI through Python |
| `out/tasks/` | **The task packages** |
| `out/runs/<feature>/` | Per-feature evidence: agent transcripts, validation runs (JUnit XML), mutation results |
| `out/harbor/` | Harbor job outputs for nop and oracle |
| `out/REPORT.md`, `out/results.json`, `out/state.json` | The evidence report and pipeline state |
| `.claude/agents/` | The three Forgeline agent definitions the pipeline uses: story-writer, developer, reviewer |
| `docs/track1/` | Technical explanation, video script, slide deck and the demo video |
| `docs/brand/` | The Forgeline logo |
