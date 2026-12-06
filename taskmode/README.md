# Task Mode: the Coding Task Factory

Task Mode turns an **existing codebase** into **validated coding challenges** for
evaluating AI coding agents. Each challenge comes with a requirements-style
statement, a starting state, a reference solution and hidden tests, and is kept
only if a deterministic gate proves the tests really judge it.

It runs on top of the Software Factory: the codebase it mines (Pulse) was built
by the factory's agents, the AI task author writes requirements in the house
style of the factory's `story-writer` agent, and the validator applies the
factory's own rule that **every test must be able to fail**.

## Pipeline

```
existing repo ──► 1 MINE ──► 2 GENERATE ──► 3 VALIDATE ──► task bundle ──► 4 EVALUATE ──► 5 EVIDENCE
                  modules     deterministic    N runs, fail-to-pass,         AI solvers      report.md
                  with tests  (seeded bugs)    no flakiness, no leaks        in a sandbox
                              AI agent         (rejects otherwise)
                              (features, bug
                              reports)
```

| Stage | Script | What it does | AI? |
|---|---|---|---|
| 1. Mine | `mine.mjs` | Finds source modules with real logic that the unit suite exercises; proves the baseline suite is green | No |
| 2a. Generate (deterministic) | `mutate.mjs --seed N` | Plants one realistic defect per module (10 operators: inverted checks, off-by-one, dropped guard, wrong status code…); same seed, same tasks | No |
| 2b. Generate (AI) | `generate.mjs --type feature\|bugfix-ai` | An agent removes a feature's implementation and writes a feature request, or plants a plausible defect and writes a user-facing bug report | Yes |
| 2c. Generate (factory agents) | `newfeature.mjs --all` | **New features**: the factory's **story-writer** writes the requirements, its **developer** writes the reference implementation and new unit tests, its **reviewer** audits the tests (`MODE: TEST AUDIT`) and code (one fix round). Targets are the codebase's unbuilt features (`featureTargets` in `config.json`, each with a binding scope) | Yes |
| 3. Validate | `validate.mjs <task\|all>` | The gate (see below); writes `validation.json` | No |
| 4. Evaluate | `solve.mjs --model haiku` / `--oracle` | Runs an AI agent on each task in a leak-free sandbox and scores it with the hidden tests | Solver only |
| 5. Evidence | `report.mjs` | Writes `REPORT.md` and `results.json` to `evidence/` (with `TASKMODE_CONFIG`, to an `evidence/` folder next to that config, so codebases never overwrite each other's reports) | No |

## The validation gate

A task is **valid** only if, across `validationRuns` (default 3) independent runs:

1. The reference commit passes the whole suite every run.
2. The starting state fails at least one test, the **same tests every run** (no flaky tests), and no test file fails to load.
3. Those FAIL_TO_PASS tests pass on the reference; every other test passes in both states (PASS_TO_PASS), so the task is scoped.
4. At most 25% of the suite fails (35% for feature tasks), so it is one task rather than a broken build.
5. `base.patch` touches application code only, never tests, and `reference.patch` restores the reference exactly.
6. `PROMPT.md` contains no line of the removed reference code.

**New-feature tasks** (layout `additive`: `tests.patch` + `reference.patch`) get the
same gate from the other direction: the new tests fail on today's code and pass
with the developer's implementation, every pre-existing test passes in both,
`tests.patch` touches tests only, `reference.patch` application code only, and no
implementation line appears in `PROMPT.md` (exported signatures may). On top, the
**reviewer agent must approve**: a task it rejects is never published, and its
test audit rejects any hidden test that checks behaviour the requirements never state.

## A task bundle

```
tasks/<id>/
  task.json        type, generator (tier, operator/model, seed), source commit and module,
                   difficulty estimate, FAIL_TO_PASS list, PASS_TO_PASS count, hidden test files
  PROMPT.md        what the solver reads: the requirement or bug report, never the answer
  base.patch       reference commit -> starting state (application code only)
  reference.patch  starting state -> reference (the reference solution)
  validation.json  the gate's verdict and evidence
  solutions/       one <model>.json + <model>.patch per solver run
```

To use a task anywhere: check out the source repo at `task.json.source.commit`,
apply `base.patch`, delete `hidden_test_files`, give the agent `PROMPT.md`; then
restore the hidden tests and run the suite. Resolved means every FAIL_TO_PASS
test passes and no other test breaks.

## Run it

Prerequisites: Node 20+, Git, and the source repo checked out where `repo` in the
config points (`output/pulse` for the default `taskmode/config.json`), with its
dependencies installed (`npm ci`, `pip install -r requirements.txt`, ...). The
AI stages (`generate`, `newfeature`, `solve --model`) also need Claude Code, signed
in (`claude`, then `/login`); both the native installer and an npm global install
work on Windows, and `FACTORY_CLAUDE` points at any other binary. Every AI call is
capped by `--max-budget-usd` (3 per call by default); `mine`, `mutate`, `validate`,
`solve --oracle` and `report` make no model calls and cost nothing.

```bash
node taskmode/mine.mjs                             # 1. candidates.json
node taskmode/mutate.mjs --seed 42 --count 5       # 2a. deterministic tasks
node taskmode/mutate.mjs --seed 101 --count 3 --compound 2     # 2a. harder: 2 defects in 2 modules
node taskmode/generate.mjs --type feature --count 2 --seed 1   # 2b. AI feature tasks
node taskmode/generate.mjs --type bugfix-ai --seed 3 --count 1 # 2b. AI bug reports
node taskmode/generate.mjs --type feature --scope large --module src/lib/auth/session.ts  # 2b. harder
node taskmode/validate.mjs all                     # 3. re-validate everything from scratch
node taskmode/solve.mjs --oracle                   # 4. harness self-check (must resolve 100%)
node taskmode/solve.mjs --model haiku --skip-done  # 4. score a model (skips tasks it already attempted)
node taskmode/solve.mjs --model haiku --task <id>  # 4. re-score one task (overwrites its earlier solution)
node taskmode/report.mjs                           # 5. evidence/REPORT.md
```

Generators add new bundles to the config's `tasksDir`; pass `--out <folder>` to
`mutate`, `generate` or `newfeature` to keep an experiment out of the main set.

**Repeatability** means the same seed gives the same task: `base.patch`,
`reference.patch`, `PROMPT.md` and the FAIL_TO_PASS set are byte-identical
(`task.json` and `validation.json` carry timestamps). To check it, generate the
same seed into a second folder (`--out .runs/repeat-seed42` for seed 42, which
`report.mjs` then compares) or diff two folders with
`diff -r --exclude=task.json --exclude=validation.json A B`.

Difficulty levers: `--compound N` (several defects in different modules),
`--scope large` (whole-module features, bugs whose symptom is far from the
cause), and the choice of codebase.

`config.json` points at the source repo, the pinned commit, the number of
validation runs, what the solver sandbox excludes, and the models used.

## Any codebase: the project profile

Nothing in Task Mode assumes a language or a layout. Every stage reads a
**project profile** (`profile.mjs`): language, source and test folders, test
file pattern, test runner, coverage tool, whether the project deploys. It is
detected from the repo, then overridden by `<repo>/.factory/project.json` (written
by `brownfield/adopt.mjs` from the codebase-analyst's findings), then by a
`profile` block in the config.

| Runner | How results are collected | Tried here |
|---|---|---|
| `vitest` | JSON reporter | yes (Pulse) |
| `unittest` | bundled `runners/unittest_json.py` (standard library only; coverage via coverage.py, used automatically when it is installed) | yes (Corner Shop) |
| `jest` | JSON reporter | yes (adapter check: suite, coverage, red-before-green) |
| `pytest` | JUnit XML (coverage via `pytest-cov`, or coverage.py) | yes (adapter check: suite, coverage, red-before-green) |
| `go` | `go test -json` (coverage via `-coverprofile`) | not yet |
| `junit` | any `test.command` that writes JUnit XML to `test.reportPath` | not yet |

Bug operators come in a C-like set (TS/JS, Go, Java, C#) and a Python set.
Missing-feature imports are handled per language (in Python a missing name
fails the whole test module on the starting state, which still counts as fail).

**One config per codebase:** `TASKMODE_CONFIG=<file> node taskmode/<stage>.mjs`
(PowerShell: `$env:TASKMODE_CONFIG="<file>"; node taskmode/<stage>.mjs`). Paths inside
the file are relative to it, and its report goes to `evidence/` next to it. Example:
`examples/shop-python.taskmode.json`, results in `examples/RESULTS.md`. The
orchestrator's `/factory tasks <project>` writes one per project at
`output/<project>-tasks/taskmode.json`.

Python needs `python` (Windows) or `python3` on PATH (`FACTORY_PYTHON` overrides), Go
projects need `go`. Coverage needs the project's tool installed: `@vitest/coverage-v8`,
Jest's built-in coverage, `pytest-cov`, `coverage` (coverage.py) or `go`.

**Auditing a failed solve:** `node taskmode/replay.mjs <task> <model>` lists the
hidden tests a solver's patch missed, to tell a model failure from an
under-specified task.

## Limitations

- The solver sandbox has no dependencies installed, so solvers can read and edit but not
  run tests. This makes the benchmark harder than one with execution.
- Mining relies on unit tests; behaviour covered only by end-to-end tests (for
  example Pulse's four QA-found UI bugs) is not mined yet.
- Difficulty is an estimate until solver results exist; the report shows observed results.
- On Pulse, current Claude models resolve every generated task, including the
  compound and large-scope tiers (see `evidence/REPORT.md`). The tasks are valid
  but do not separate models on pass rate; cost per resolved task does. Harder
  sets need a larger codebase, more compound defects, or terser prompts.
