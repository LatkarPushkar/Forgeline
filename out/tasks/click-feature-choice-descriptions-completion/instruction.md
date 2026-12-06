# Per-choice descriptions in `click.Choice`, shown in shell completion and help

## Background
`click.Choice` restricts a value to a fixed set, but each choice is only a bare string. The shell completion protocol already lets every `CompletionItem` carry a `help` string, and zsh and fish display it next to the candidate. `Choice.shell_complete` never fills it in, so mode-style options such as `--mode fast|safe` cannot explain their values. The help page has no place to explain them either.

## User story
As a CLI author, I want to attach a short description to each choice of a `click.Choice` so that users see what each value means in shell completion (zsh, fish) and in `--help`.

## Acceptance criteria

### Construction and validation
1. `click.Choice` accepts a new optional keyword argument `descriptions`. Its default is `None`, which means no descriptions. With `descriptions=None` or `descriptions={}`, every behaviour is identical to Click 8.5.1.
2. `descriptions` is a mapping from a choice to its description string. `Choice(["fast", "safe"], descriptions={"fast": "Skip checks"})` constructs without error. Not every choice needs a description.
3. If any key in `descriptions` is not one of the choices, construction raises `ValueError`. Example: `Choice(["fast", "safe"], descriptions={"slow": "x"})` raises `ValueError`. The message names the offending key, for example it contains `'slow'`.
4. For choices that are `enum.Enum` members, a key may be the member itself (`Color.RED`) or the member's name as a string (`"RED"`). Both forms are equivalent, and a valid key of either form never raises. A string that is neither a member name nor a choice raises `ValueError`.
5. If a member and its name are both given as keys, the construction does not fail. The result has one description per choice, and the member key takes precedence.
6. Key matching at construction is exact against the original choices (or enum member names). It is not subject to `case_sensitive` or `token_normalize_func`. With `case_sensitive=False`, `descriptions={"FAST": "x"}` for choices `["fast"]` still raises `ValueError`.
7. Description values are used as given. An empty string is treated as having no description for completion, in the same way as `None` (see criterion 10), and it is not listed in help (see criterion 15).

### Shell completion
8. `Choice.shell_complete(ctx, param, incomplete)` returns `CompletionItem` objects. A choice with a description is returned as `CompletionItem(value, help=description)`. A choice without one is returned with `help=None`.
9. Example: for `Choice(["fast", "safe"], descriptions={"fast": "Skip checks"})` and `incomplete=""`, the result is, in order, `[CompletionItem("fast", help="Skip checks"), CompletionItem("safe", help=None)]`.
10. A choice with an empty-string description gets `help=None`.
11. Filtering and ordering are unchanged. Only choices whose normalized value starts with `incomplete` are returned, in the original choice order.
12. Case-insensitive matching behaves as before. With `case_sensitive=False` and `descriptions={"fast": "Skip checks"}`, `incomplete="FA"` returns one item. Its `value` is the normalized (casefolded) form `"fast"` and its `help` is `"Skip checks"`. The description lookup uses the original choice, not the normalized text.
13. For Enum choices, the completion `value` is the member name, as today, and `help` is the description keyed by the member or by its name.
14. Bash completion output is unchanged. Bash has no help field, so the output for the same program is byte-for-byte identical with or without descriptions. Zsh output uses the description as the help line. For fish, the output is `plain,<value>\t<description>`. For choices without a description, zsh and fish output is unchanged from today.

### Help page
15. When `show_choices=True` (the default) on an option whose type is a `Choice` with at least one non-empty description, `--help` lists each described choice on its own line under that option's help entry. Each line has the form `name: description`. `name` is the normalized choice value shown in the metavar, which is the enum member's name for enums. Choices without a description, or with an empty one, are not listed.
16. The lines appear after the option's help text, including any `[default: ...]` / `[required]` suffix. They appear in the order of `choices`. Each line is indented two spaces further than the option's help text column. The lines are never merged into one paragraph, and they do not appear on the option's first line.
17. Example: for `--mode [fast|safe]` with help `Run mode.` and `descriptions={"fast": "Skip checks", "safe": "Run all checks"}`, the entry is:
    ```
      --mode [fast|safe]  Run mode.
                            fast: Skip checks
                            safe: Run all checks
    ```
    If the option has no help text of its own, the choice lines still appear under the option, and the first line of the entry is the option spec alone.
18. With `show_choices=False`, no choice descriptions are shown in the help page. The help is identical to a choice with no descriptions. Completion still returns the descriptions.
19. A `Choice` with no descriptions produces help output identical to Click 8.5.1.
20. Arguments (`click.argument`) are unchanged. Their help line does not list descriptions, but completion help is still provided.
21. Description text containing `\n` is shown as given and not reflowed. Callers should pass single-line text. Completion for fish and zsh already collapses newlines.

### Introspection
22. `Choice.to_info_dict()` includes a `"descriptions"` key. It is a plain `dict` mapping each described choice to its description. For Enum choices the keys are the same member or name keys the caller supplied, normalized to the member. It is `{}` when none were given. Existing keys (`choices`, `case_sensitive`, and the base keys) are unchanged.
23. A `Command.to_info_dict()` containing such an option carries the `descriptions` entry inside the option's `type` dict.

### Other behaviours
24. Conversion, error messages (`'x' is not one of 'fast', 'safe'.`), missing-value messages, metavar, `repr` and prompts are unchanged by `descriptions`.
25. `Choice.descriptions` is readable as a public attribute after construction. It is a mapping keyed by the original choice objects. An empty mapping means no descriptions.

## Public interface
- `click.Choice(choices: Iterable[T], case_sensitive: bool = True, descriptions: Mapping[T | str, str] | None = None)`. It lives in `click.types.Choice` and is already exported as `click.Choice`.
- `descriptions`: optional. Keys are choices (or Enum member names). Values are `str`. It is keyword-capable and is the last parameter, so existing positional calls still work.
- Attribute: `Choice.descriptions: Mapping[T, str]`.
- `Choice.to_info_dict()` gains `"descriptions"` (the type dict `ChoiceInfoDict` gains `descriptions`).
- `Choice.shell_complete` keeps its signature. Only the `help` of the returned items changes.
- Raises `ValueError` for an unknown key.
- No new top-level exports.

## Examples

Completion:
```python
import click
from click.shell_completion import ShellComplete

@click.command()
@click.option("--mode", type=click.Choice(
    ["fast", "safe"], descriptions={"fast": "Skip checks"}))
def cli(mode): ...

ctx = click.Context(cli)
items = click.Choice(["fast", "safe"],
                     descriptions={"fast": "Skip checks"}).shell_complete(
    ctx, cli.params[0], "")
# [CompletionItem('fast', help='Skip checks'), CompletionItem('safe', help=None)]
```
Fish output for `--mode ""` completion:
```
plain,fast	Skip checks
plain,safe
```
Zsh output (type, value, help per item):
```
plain
fast
Skip checks
plain
safe
_
```
Bash output:
```
plain,fast
plain,safe
```

Help:
```python
@click.command()
@click.option("--mode", type=click.Choice(
    ["fast", "safe"],
    descriptions={"fast": "Skip checks", "safe": "Run all checks"}),
    help="Run mode.")
def cli(mode): ...
```
`CliRunner().invoke(cli, ["--help"]).output` contains:
```
  --mode [fast|safe]  Run mode.
                        fast: Skip checks
                        safe: Run all checks
```

Error:
```python
click.Choice(["fast", "safe"], descriptions={"slow": "x"})
# ValueError: ... 'slow' ...
```

Info dict:
```python
click.Choice(["a", "b"], descriptions={"a": "A"}).to_info_dict()["descriptions"]
# {'a': 'A'}
```

## Out of scope
- Descriptions for other types (`IntRange`, `Path`, etc.), or for `click.Choice` used through `click.prompt` text.
- Translating descriptions, or other localisation changes.
- Changing the bash completion script or protocol.
- Wrapping, markup or styling of descriptions beyond the plain `name: description` lines.
- Listing descriptions in the usage line, in error messages, or in `Argument` help.
- Runtime validation of the description text beyond requiring strings.
