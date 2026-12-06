# Forgeline Task Factory - Evidence Report

Repository **pallets/click** at release `8.5.1`, commit `cf19179e8e2fd54c601378cec9e0d21bb12b6fb1` (base suite: 2434 passed in the task image (2356 passed, 103 skipped on the Windows host)). Upstream main checked at `08b803cf32ceb2ae6a772c62d5da42757a897d44`.

Generated 2026-12-06 21:13. Valid tasks: **7** of 7 built, from 12 proposed candidates.

| Task | Kind | Title | Area | Interaction | F2P | P2P | Gate | nop | oracle | Mutants killed | Review | Cost |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `click-feature-option-conflicts-with` | feature | Declare mutually exclusive options with `conflicts_with` | options & arguments | decorator kwarg | 31 | 2435 | valid | 0.0 | 1.0 | 12/13 | CHANGES_REQUESTED | $2.552 |
| `click-feature-duration-param-type` | feature | `click.Duration` parameter type that parses human durations into `timedelta` | parameter types & validation | new param type | 70 | 2434 | valid | 0.0 | 1.0 | 19/20 | APPROVED | $1.278 |
| `click-feature-prompt-max-attempts` | feature | Limit retries on invalid prompt input with `max_attempts` | prompts & confirmation | function kwarg | 51 | 2435 | valid | 0.0 | 1.0 | 13/18 | APPROVED | $2.629 |
| `click-feature-clirunner-expect-exit-code` | feature | `CliRunner.invoke(..., expected_exit_code=...)` asserts the exit status with a useful failure message | testing utilities (CliRunner) | testing API | 17 | 2435 | valid | 0.0 | 1.0 | 8/11 | CHANGES_REQUESTED | $2.105 |
| `click-feature-exception-hint` | feature | `ClickException(hint=...)` adds a 'Hint:' line to error output | exceptions & exit codes | exception kwarg | 53 | 2434 | valid | 0.0 | 1.0 | 2/3 | APPROVED | $2.046 |
| `click-feature-choice-descriptions-completion` | feature | Per-choice descriptions in `click.Choice` shown in shell completion and help | shell completion | param type kwarg | 25 | 2434 | valid | 0.0 | 1.0 | 19/20 | APPROVED | $1.582 |
| `click-feature-context-call-on-success` | feature | `Context.call_on_success` runs callbacks only when the command finished without error | context & invocation | new method | 39 | 2436 | valid | 0.0 | 1.0 | 16/20 | CHANGES_REQUESTED | $1.835 |

Expected: nop = 0.0 (feature tests fail, regression tests pass), oracle = 1.0.

## Validation matrix

Run 1 of the offline gate shown (all runs must agree). Base = release commit + hidden tests; solution = base + reference patch. Superseded = existing tests a change task retires.

| Task | Kind | base: F2P failing | base: P2P passing | solution: F2P passing | solution: P2P passing | superseded | runs identical | gate |
|---|---|---|---|---|---|---|---|---|
| `click-feature-choice-descriptions-completion` | feature | 25/25 | 2434/2434 | 25/25 | 2434/2434 | 0 | yes | valid |
| `click-feature-clirunner-expect-exit-code` | feature | 17/17 | 2435/2435 | 17/17 | 2435/2435 | 0 | yes | valid |
| `click-feature-context-call-on-success` | feature | 39/39 | 2436/2436 | 39/39 | 2436/2436 | 0 | yes | valid |
| `click-feature-duration-param-type` | feature | 70/70 | 2434/2434 | 70/70 | 2434/2434 | 0 | yes | valid |
| `click-feature-exception-hint` | feature | 53/53 | 2434/2434 | 53/53 | 2434/2434 | 0 | yes | valid |
| `click-feature-option-conflicts-with` | feature | 31/31 | 2435/2435 | 31/31 | 2435/2435 | 0 | yes | valid |
| `click-feature-prompt-max-attempts` | feature | 51/51 | 2435/2435 | 51/51 | 2435/2435 | 0 | yes | valid |

## Variation

> This report covers the 7 feature tasks, which were generated before task kinds existed. The click bug-fix and
> change tasks (2 bug fixes, 1 change) are in [`out/click-kinds/REPORT.md`](click-kinds/REPORT.md). Across both
> click runs there are 10 valid tasks of 3 kinds.

7 valid tasks. Kinds: feature (7). Behaviour areas: 7 distinct. Modules: src/click/core.py (2), src/click/types.py (2), src/click/exceptions.py (1), src/click/termui.py (1), src/click/testing.py (1). Interactions: decorator kwarg (1), exception kwarg (1), function kwarg (1), new method (1), new param type (1), param type kwarg (1), testing API (1).

Candidates are picked greedily so each new task adds a new kind first, then a new area, module and interaction.

## Rejected or failed


## Candidates not selected

- `option-help-sections` (help & formatting): Group options into named help sections with `help_section`
- `style-hyperlink` (output & styling): Terminal hyperlinks via `click.style(..., link=url)`
- `deprecated-envvar` (environment variables & defaults): Accept old environment variable names with a warning via `deprecated_envvar`
- `command-aliases` (commands & groups): Command aliases via `@group.command(aliases=[...])`
- `path-extensions` (file & path handling): Restrict `click.Path` to file extensions with `extensions=`
