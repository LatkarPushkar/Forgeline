# Forgeline Task Factory - Evidence Report

Repository **pallets/click** at release `8.5.1`, commit `cf19179e8e2fd54c601378cec9e0d21bb12b6fb1` (base suite: 2356 passed, 0 failed, 103 skipped). Upstream main checked at `08b803cf32ceb2ae6a772c62d5da42757a897d44`.

Generated 2026-12-06 21:41. Valid tasks: **3** of 3 built, from 8 proposed candidates.

| Task | Kind | Title | Area | Interaction | F2P | P2P | Gate | nop | oracle | Mutants killed | Review | Cost |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `click-bugfix-bool-type-non-string-default-crash` | bugfix | BoolParamType crashes with AttributeError on an integer default such as 1 or 0 | parameter types & validation | CLI behaviour | 17 | 2444 | valid | 0.0 | 1.0 | 10/12 | APPROVED | $0.879 |
| `click-change-non-bool-flag-envvar-strict` | change | An unrecognized env var value for a non-boolean flag is an error instead of being silently ignored | environment variables & defaults | env var | 10 | 2443 | valid | 0.0 | 1.0 | 2/4 | CHANGES_REQUESTED | $1.661 |
| `click-bugfix-confirmation-prompt-with-default` | bugfix | confirmation_prompt cannot be passed when the user accepts a non-empty or non-string default | prompts & confirmation | CLI behaviour | 6 | 2444 | valid | 0.0 | 1.0 | 6/9 | APPROVED | $0.636 |

Expected: nop = 0.0 (feature tests fail, regression tests pass), oracle = 1.0.

## Validation matrix

Run 1 of the offline gate shown (all runs must agree). Base = release commit + hidden tests; solution = base + reference patch. Superseded = existing tests a change task retires.

| Task | Kind | base: F2P failing | base: P2P passing | solution: F2P passing | solution: P2P passing | superseded | runs identical | gate |
|---|---|---|---|---|---|---|---|---|
| `click-bugfix-bool-type-non-string-default-crash` | bugfix | 17/17 | 2444/2444 | 17/17 | 2444/2444 | 0 | yes | valid |
| `click-bugfix-confirmation-prompt-with-default` | bugfix | 6/6 | 2444/2444 | 6/6 | 2444/2444 | 0 | yes | valid |
| `click-change-non-bool-flag-envvar-strict` | change | 10/10 | 2443/2443 | 10/10 | 2443/2443 | 11 | yes | valid |

## Variation

3 valid tasks. Kinds: bugfix (2), change (1). Behaviour areas: 3 distinct. Modules: src/click/core.py (1), src/click/termui.py (1), src/click/types.py (1). Interactions: CLI behaviour (2), env var (1).

Candidates are picked greedily so each new task adds a new kind first, then a new area, module and interaction.

## Rejected or failed


## Candidates not selected

- `prompt-enum-choice-labels` (prompts & confirmation): Prompts list Enum choices as 'Color.RED', which the prompt then rejects
- `suggestions-skip-hidden` (commands & groups): 'Did you mean' suggestions no longer offer hidden commands or hidden options
- `help-sequence-default-formatting` (help & formatting): Format each item of a multiple/nargs default in help with the same rules as a single default
- `choice-completion-keeps-spelling` (shell completion): Case-insensitive Choice completion suggests the declared spelling instead of casefolded text
- `style-color-name-normalization` (output & styling): click.style accepts color names in any case and with '-' or ' ', and suggests close names on error
