# Forgeline Task Factory: technical explanation

## Goal and scope

Track 1 asks for a *factory*, not hand-made tasks. From one public repository at a real commit, it
must continuously produce realistic coding tasks (new features, changes to existing behaviour and bug
fixes) in the Harbor 0.25 format. Each task
must score 0.0 when nothing is done (nop) and 1.0 with the reference solution (oracle).

- **Repository:** any Python repository with a pytest suite. The pipeline holds no repository-specific code
  (see "Reusable on any repository" below). pallets/click, the repository the organisers made compulsory, is
  the main example; python-humanize/humanize is a second one, built from written requests.
- **Base commit (click):** `cf19179e8e2fd54c601378cec9e0d21bb12b6fb1`, release tag 8.5.1, the latest release.
  Its suite passes: 2434 passed and 0 failed in the task's Linux image (2356 passed and 0 failed on the
  Windows host).
- **Task types:** new features only. Every task starts from the unmodified release commit. No bug
  fixes, and no tasks made by deleting existing code.

## Three kinds of task: feature, change, bug fix

The brief says a task can be a new feature, a change to a feature, or a bug fix. `--kinds feature,change,bugfix`
(the default) asks the proposer for all three, and each kind gets its own requirement document and its own
gate rule:

- **feature**: a requirement document for a new capability. The hidden tests fail on the release commit and
  pass with the reference solution, and every existing test passes in both states.
- **change**: the document states the current behaviour, the required behaviour and what stays the same. A
  real change can contradict existing tests that assert the old behaviour. These may be retired, under four
  checks: the developer declares each one (it may not edit them), the reviewer audits the list, the gate
  checks that each passes before and fails after in every run, and there are at most 10 test functions. They are left out
  of PASS_TO_PASS and listed in `tests/superseded.json`, so the grader ignores them. Any other failing test is
  a regression and rejects the task.
- **bugfix**: an issue-style report (steps to reproduce, actual and expected behaviour). The proposer must
  find a defect that really exists at the release commit; the developer writes the failing tests first, then
  the fix. The gate proves the bug is real: the hidden tests fail before and pass after.

Evidence (`out/click-kinds/REPORT.md`): asked for `--kinds bugfix,change` on click 8.5.1, the proposer found
two real defects (`BoolParamType` crashes on an integer default; `confirmation_prompt` cannot be passed with a
non-string default) and one behaviour change (an unrecognised environment value for a non-boolean flag
becomes an error instead of being ignored). All three are valid over 3 runs, with nop = 0.0 and oracle = 1.0.
The change retires the 11 parametrised cases of one existing test, `test_envvar_string_flag_value`, which
asserted the old behaviour.

To be transparent: the first version of the rule counted parametrised cases, so this task was rejected
("11 superseded tests, max 10"). After seeing it, the limit was changed to count test **functions** (the
cases of one test assert one rule). The task was then re-validated through the unchanged gate. Both
outcomes are in the run log.

The validation matrix the brief describes is in every `REPORT.md`. For each task it shows the hidden tests
failing on the base, the existing tests passing on the base, both passing with the solution, and whether the
runs were identical. For the click tasks validated before the matrix existed, it is rebuilt from their
stored JUnit files.

Variation is measured, not claimed. The selection picks a new kind first, then a new area, module and
interaction, and the report counts tasks per kind, area, module and interaction.

Guardrails: no security exploits or vulnerabilities as tasks; a solution adding process, network,
`eval`/`exec`, pickle loading or file deletion is rejected; agents have no web access and a budget per call.

## Reusable on any repository

The pipeline is generic; one JSON **profile** per repository carries everything specific to it:
- repository URL, base tag and licence;
- source folder, test folder and import path;
- install commands for the host and for the task image, and the Docker base image;
- the upstream branch and changelog;
- optional hints for the agents: domain, behaviour areas, test helpers, API style.

`forgeline_tf.py init <repo-url>` writes the profile by inspecting the repository:
- the newest final release tag;
- the licence (from `pyproject.toml` or the LICENSE file);
- the layout (`src/<pkg>` or `<pkg>`);
- the test folder and the changelog;
- the test dependencies (a `test` extra, a dependency group or a requirements file).

The agent prompts, the Dockerfile and `test.sh` templates, the scope check and the task ids are all filled
from the profile.

**Two ways to get tasks.** By default the proposer finds tasks of the requested kinds itself. With `--requests file.txt`,
you write the tasks in plain English, one per paragraph. The proposer turns each request into a full
specification and keeps your intent; the same story-writer, developer, reviewer, gate, repair round,
Harbor checks and mutation testing then apply.

**Proof of reuse:**
- **click**, with a hand-tuned profile: the 7 shipped tasks. Re-exporting them through the generic code
  reproduces the packages, apart from one Dockerfile comment line and a new `source` metadata field.
- **humanize** (MIT, src layout, 762 tests): `init` wrote its profile unchanged. Two written requests then
  went through the whole pipeline; the results are in `out/humanize/REPORT.md`:
  - `percentage-formatter` is valid: 36 FAIL_TO_PASS and 763 PASS_TO_PASS tests, identical over 3 offline runs,
    Harbor nop = 0.0 and oracle = 1.0, and its tests kill 15 of 15 mutants.
  - `parse-naturalsize` was rejected. A locale test written by the developer passed on Windows but failed in
    the clean Linux image, the repair round did not fix it, and the instruction repeated solution lines. The
    gate logged both reasons and nothing was shipped. This is the gate doing its job on a new repository.

**Scope, stated plainly:** the runner is pytest, so "any repository" means any Python repository with a
pytest suite. Repositories in other languages would need a runner adapter: an install step and a test
command that writes JUnit XML. The profile already has `language` and `test_runner` fields for this.

## Design decisions

1. **Generate by building, not by removing.** Many task factories delete existing code and ask the
   solver to re-create it. Track 1 forbids starting from a modified repository, so each feature is
   *built*. Requirements are written first, then the implementation and the tests. The starting state
   is always the real release commit, and the reference solution is new code that does not exist
   upstream.
2. **Specialised agents with one job each, reused from Forgeline.** Forgeline is our AI software
   factory: 21 agents with narrow roles and restricted tools. The pipeline reuses three of their
   definitions unchanged (`.claude/agents/*.md`), passed as system-prompt files to the Claude Code CLI:
   - **story-writer** (requirements only, read-only tools);
   - **developer** (code and tests, scoped to the profile's source folder, `src/click/` for click, and
     one new test file);
   - **reviewer** (`MODE: TEST AUDIT`, review-to-refute, read-only).

   A fourth role, the proposer, has no agent file. It is a product-analyst prompt.
3. **The requirement document is the contract.** `instruction.md` must state every behaviour the tests
   check: inputs, exact outputs, messages, exit codes, the public interface and its defaults. The
   reviewer rejects tests that check unstated behaviour, so a capable solver can reach 1.0 from the
   document alone.
4. **A deterministic gate decides, not the agents.** Agent claims ("tests pass") are never trusted.
   The gate runs the real suite in the real task image:
   - offline (`--network none`);
   - 3 independent runs;
   - in both states (base + hidden tests, and base + solution + hidden tests).

   It derives `fail_to_pass` and `pass_to_pass` from the results. A task is kept only when the new
   tests fail before and pass after, every regression test passes in both states, the results are
   identical across runs, the patch touches only the profile's source paths and adds no unsafe code
   (process, network, `eval`/`exec`, pickle loading, file deletion), and the instruction contains no
   solution line.
5. **Validate where Harbor runs.** The first version validated on the Windows host. In the Linux image,
   24 click pager tests that pass on Windows fail. So the regression set is computed inside the same
   Docker image Harbor builds, and the image installs `less` so click's own suite is fully green there.
6. **Collection errors count as failure, not as a crash.** A feature test file often imports a name
   that does not exist yet (for example `from click import Duration`). pytest normally aborts the whole
   session on such an import error, which would leave the regression set unrun. Both the gate and
   `test.sh` use `--continue-on-collection-errors`. A missing feature test counts as not passing, and
   the regression tests still run.
7. **One automatic repair round.** When the gate finds that a solution breaks an existing test or
   leaves a hidden test failing, the
   developer gets the gate's exact failures once and must fix the implementation without editing any
   existing test. The repaired task is validated again from scratch.
8. **Reward exactly as specified.** `grade.py`: any `pass_to_pass` failure gives 0.0; otherwise the
   share of passing `fail_to_pass` tests. A skipped regression test is not a failure, since a few click
   tests skip by platform.
9. **Mutation testing proves the tests have teeth.** The reference solution is broken one *changed*
   line at a time with 12 operators: negated condition, `==`/`!=`, `<`/`<=`, `>`/`>=`, `and`/`or`,
   `True`/`False`, `+`/`-`, `return None`, and `raise` replaced by `pass`. The feature tests run on each
   mutant. A surviving mutant is either an equivalent change or a gap in the tests, and the report lists
   them.

## Task variation strategy

The proposer is asked for twice as many candidates as needed (12), spread over 12 behaviour areas of a
CLI toolkit:

- options and arguments
- parameter types
- help and formatting
- prompts
- output and styling
- testing utilities
- shell completion
- context and invocation
- environment variables
- commands and groups
- files and paths
- exceptions and exit codes

It must avoid upstream work. It is given `git log 8.5.1..origin/main` and the unreleased changelog, and
every task records the upstream commit it was checked against (`upstream_main_checked` in `task.toml`).

Selection is greedy and deterministic. At each step it picks the candidate that adds:

- a new task **kind**: feature, change or bug fix (weight 8);
- a new behaviour **area** (weight 4);
- a new **module** (weight 2);
- a new kind of **interaction** (weight 1): decorator keyword, new parameter type, new function or
  method, testing API, exception keyword.

The 7 feature tasks (generated before task kinds were added, so all are features) differ in behaviour,
rules and interactions (modules are the files each reference solution changes):

| Task | Area | Interaction | Module |
|---|---|---|---|
| `option-conflicts-with` | options & arguments | decorator kwarg (`conflicts_with=`) | core.py |
| `duration-param-type` | parameter types | new param type (`click.Duration`) | types.py, `__init__.py` |
| `prompt-max-attempts` | prompts & confirmation | function kwarg (`max_attempts=`) | termui.py, core.py, decorators.py |
| `clirunner-expect-exit-code` | testing utilities | testing API (`expected_exit_code=`) | testing.py |
| `choice-descriptions-completion` | shell completion | param type kwarg (`descriptions=`) | types.py, core.py, formatting.py |
| `context-call-on-success` | context & invocation | new method (`Context.call_on_success`) | core.py |
| `exception-hint` | exceptions & exit codes | exception kwarg (`hint=`) | exceptions.py |

## Results

| Task | F2P | P2P | nop | oracle | Mutants killed | Reviewer | Cost |
|---|---|---|---|---|---|---|---|
| `option-conflicts-with` | 31 | 2435 | 0.0 | 1.0 | 12/13 | changes requested | $2.55 |
| `duration-param-type` | 70 | 2434 | 0.0 | 1.0 | 19/20 | approved | $1.28 |
| `prompt-max-attempts` | 51 | 2435 | 0.0 | 1.0 | 13/18 | approved | $2.63 |
| `clirunner-expect-exit-code` | 17 | 2435 | 0.0 | 1.0 | 8/11 | changes requested | $2.11 |
| `exception-hint` | 53 | 2434 | 0.0 | 1.0 | 2/3 | approved | $2.05 |
| `choice-descriptions-completion` | 25 | 2434 | 0.0 | 1.0 | 19/20 | approved | $1.58 |
| `context-call-on-success` | 39 | 2436 | 0.0 | 1.0 | 16/20 | changes requested | $1.84 |

All 7 tasks match the Harbor matrix. 89 of 105 mutants were killed (85%). At most 20 mutants are
sampled per task; `exception-hint` changes few lines that the operators apply to, so it has only 3.
The surviving mutants are listed per task in `out/runs/<feature>/mutation.json`. The builds cost
about $14 in total.

**Bug fixes and a change on click** (`out/click-kinds/`, `--kinds bugfix,change`):

| Task | Kind | F2P | P2P | Superseded | nop | oracle | Mutants killed | Reviewer | Cost |
|---|---|---|---|---|---|---|---|---|---|
| `bool-type-non-string-default-crash` | bugfix | 17 | 2444 | 0 | 0.0 | 1.0 | 10/12 | approved | $0.88 |
| `confirmation-prompt-with-default` | bugfix | 6 | 2444 | 0 | 0.0 | 1.0 | 6/9 | approved | $0.64 |
| `non-bool-flag-envvar-strict` | change | 10 | 2443 | 11 (1 function) | 0.0 | 1.0 | 2/4 | changes requested | $1.66 |

**A second repository, from written requests** (`out/humanize/`):

| Task | Kind | F2P | P2P | nop | oracle | Mutants killed | Reviewer | Cost |
|---|---|---|---|---|---|---|---|---|
| `percentage-formatter` | feature | 36 | 763 | 0.0 | 1.0 | 15/15 | changes requested | $1.10 |
| `parse-naturalsize` | feature | rejected by the gate (see "Reusable on any repository") | | | | | | $1.82 |

**In total:** 11 valid tasks across 2 repositories and all 3 kinds (8 features, 2 bug fixes, 1 change).
Every one scores nop = 0.0 and oracle = 1.0, and 122 of 145 mutants were killed (84%). One built task was
rejected and not shipped.

## Models and tools (declared)

| Role | Model | Tools allowed |
|---|---|---|
| Proposer (product analyst) | Claude Opus (`opus` alias in Claude Code) | Read, Glob, Grep |
| story-writer | Claude Sonnet (`sonnet`) | Read, Glob, Grep |
| developer | Claude Sonnet (`sonnet`) | Read, Edit, Write, Glob, Grep, Bash |
| reviewer (test audit) | Claude Opus (`opus`) | Read, Glob, Grep |

- **Agent runtime:** Claude Code CLI 2.1 in headless mode (`claude -p --output-format json`), with web
  access disabled and a per-call budget cap.
- **Other tools:** Harbor 0.25.0, Docker 29, Git, Python 3.12, pytest 8.4.1.

The pipeline itself is standard-library Python. It was written with help from Claude Code (Claude
Opus).

## Assumptions

- The latest release tag is "recent and stable". Its suite is green in the task image.
- A feature counts as "not upstream" when it is absent from the base commit (the gate proves this:
  its tests fail there) and absent from upstream's commits and unreleased changelog after the tag (the
  proposer is told to avoid them).
- The task environment builds with network access (clone and pip install). Tests then run offline.
- Some click tests skip by platform. Skipped regression tests are not counted as failures.

## Failure cases met, and what changed in the pipeline

No task file was edited by hand. Every fix below was a change to the pipeline, after which the
affected tasks were regenerated or re-validated automatically.

| Failure | Cause | Pipeline change |
|---|---|---|
| 24 regression tests failed in Docker but not on Windows | click's pager tests need `less`; Linux and Windows differ | Validate in the task image; install `less` in the image |
| A whole task read as 0 FAIL_TO_PASS | The new test file failed to import on the base commit, and pytest aborted collection | `--continue-on-collection-errors`; a missing feature test counts as failing |
| 2 feature tests passed before the change | They pin existing behaviour (an `Abort` path) | Those tests are kept as `pass_to_pass` and never count as feature tests |
| 2 solutions broke `tests/test_info_dict.py` | The developer added keys to `to_info_dict()` | Automatic repair round with the gate's failures; both then passed |
| Leak check rejected valid tasks | It flagged public signatures (`hint: str \| None = None`), which the instruction must show | Interface lines (signatures, parameters, annotations) are allowed; body lines are still checked |
| Patches rewrote whole files (837 lines for a 42-line change) | The developer agent saved files with CRLF on Windows | Line endings normalised to LF before diffing; patches regenerated; all tasks re-validated |
| 4 builds failed midway | The Claude usage limit was reached | Builds are independent per feature, so the 4 were simply re-run |
| Docker would not start | The minikube node from another project hung the WSL VM | Operational: WSL restarted. Not a pipeline issue |

## Known limitations

- **The reviewer's verdict is advisory; the gate decides.** For 3 tasks (`option-conflicts-with`,
  `clirunner-expect-exit-code`, `context-call-on-success`), the reviewer still returned
  CHANGES_REQUESTED after its one fix round. Its remaining findings are about test *strength*:
  a few acceptance criteria have no test of their own, some assertions are loose, and some wording in
  the instruction could be sharper. None of them makes a test check unstated behaviour. The tasks pass
  every mechanical check, so they were kept, and the findings are recorded in
  `out/runs/<feature>/build.json`. More fix rounds would cost more model calls per task.
- **The change task is the weakest.** `non-bool-flag-envvar-strict` kept a CHANGES_REQUESTED verdict after
  its fix round, and its tests killed only 2 of 4 mutants. It also passed only after the superseded limit
  was changed to count test functions (see "Three kinds of task"). Only one change task has been produced
  so far, so the change rule is the least tested part of the pipeline.
- **Few bug fixes and changes so far.** The kinds were added late: 2 bug fixes and 1 change, all on click.
  The 7 feature tasks were generated before kinds existed.
- Mutation testing runs on the Windows host for speed, not in the task image. The feature tests do not
  touch the pager, which is the only part where the host and the image differ.

## Repeatability

- The base commit, the image and pytest are pinned.
- Validation runs 3 times, and a task with a differing result set is rejected.
- `pipeline/verify_tasks.py` re-runs the Harbor matrix on every package with no model calls.
- Generation is model-driven, so a fresh run proposes different features. The gate, not the run, makes
  each task valid.
- Selection, validation, export, Harbor and mutation testing are deterministic given the build outputs.
