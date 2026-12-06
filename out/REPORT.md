# Forgeline Task Factory - Evidence Report

Repository **pallets/click** at release `8.5.1`, commit `cf19179e8e2fd54c601378cec9e0d21bb12b6fb1` (base suite: 2356 passed, 0 failed, 103 skipped). Upstream main checked at `08b803cf32ceb2ae6a772c62d5da42757a897d44`.

Generated 2026-12-06 16:46. Valid tasks: **7** of 7 built, from 12 proposed candidates.

| Task | Feature | Area | Interaction | F2P | P2P | Gate | nop | oracle | Mutants killed | Review | Cost |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `click-feature-option-conflicts-with` | Declare mutually exclusive options with `conflicts_with` | options & arguments | decorator kwarg | 31 | 2435 | valid | 0.0 | 1.0 | 12/13 | CHANGES_REQUESTED | $2.552 |
| `click-feature-duration-param-type` | `click.Duration` parameter type that parses human durations into `timedelta` | parameter types & validation | new param type | 70 | 2434 | valid | 0.0 | 1.0 | 19/20 | APPROVED | $1.278 |
| `click-feature-prompt-max-attempts` | Limit retries on invalid prompt input with `max_attempts` | prompts & confirmation | function kwarg | 51 | 2435 | valid | 0.0 | 1.0 | 13/18 | APPROVED | $2.629 |
| `click-feature-clirunner-expect-exit-code` | `CliRunner.invoke(..., expected_exit_code=...)` asserts the exit status with a useful failure message | testing utilities (CliRunner) | testing API | 17 | 2435 | valid | 0.0 | 1.0 | 8/11 | CHANGES_REQUESTED | $2.105 |
| `click-feature-exception-hint` | `ClickException(hint=...)` adds a 'Hint:' line to error output | exceptions & exit codes | exception kwarg | 53 | 2434 | valid | 0.0 | 1.0 | 2/3 | APPROVED | $2.046 |
| `click-feature-choice-descriptions-completion` | Per-choice descriptions in `click.Choice` shown in shell completion and help | shell completion | param type kwarg | 25 | 2434 | valid | 0.0 | 1.0 | 19/20 | APPROVED | $1.582 |
| `click-feature-context-call-on-success` | `Context.call_on_success` runs callbacks only when the command finished without error | context & invocation | new method | 39 | 2436 | valid | 0.0 | 1.0 | 16/20 | CHANGES_REQUESTED | $1.835 |

Expected: nop = 0.0 (feature tests fail, regression tests pass), oracle = 1.0.

## Rejected or failed


## Candidates not selected

- `option-help-sections` (help & formatting): Group options into named help sections with `help_section`
- `style-hyperlink` (output & styling): Terminal hyperlinks via `click.style(..., link=url)`
- `deprecated-envvar` (environment variables & defaults): Accept old environment variable names with a warning via `deprecated_envvar`
- `command-aliases` (commands & groups): Command aliases via `@group.command(aliases=[...])`
- `path-extensions` (file & path handling): Restrict `click.Path` to file extensions with `extensions=`
