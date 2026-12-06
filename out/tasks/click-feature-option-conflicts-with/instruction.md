# Declare mutually exclusive options with `conflicts_with`

## Background
Click has no built-in way to say that two options cannot be used together. Every command that needs this has to write a callback that looks at other parameters and raises an error itself. That is repetitive. It also depends on the order Click processes the parameters in, and each author words the error differently. Packages such as click-option-group and cloup exist mostly to fill this gap.

## User story
As a CLI author, I want to declare on an option which other parameters it cannot be combined with, so that Click rejects the conflicting invocation with a consistent usage error and my command callback only runs with valid input.

## Acceptance criteria
1. `click.option(..., conflicts_with=[...])` and `click.Option(..., conflicts_with=[...])` both accept a new keyword argument `conflicts_with`. Each entry is a string naming another parameter on the same command. The name is the parameter's Python identifier (`Parameter.name`), not its option string. For example, use `"csv"`, not `"--csv"`.
2. `conflicts_with` defaults to `None`. An option without it behaves exactly as before. No conflict checking happens and no new errors can occur. An empty list or an empty tuple is normalised to `None`: `Option(['--a'], conflicts_with=[]).conflicts_with is None` and `Option(['--a'], conflicts_with=()).conflicts_with is None`. Such an option behaves exactly as one declared without `conflicts_with`, and `to_info_dict()` reports `None` for it.
3. `conflicts_with` accepts any sequence of strings (list or tuple). A bare string is not a supported form.
4. A conflict exists when the declaring option and a named parameter both have a value whose source is `ParameterSource.COMMANDLINE` or `ParameterSource.ENVIRONMENT`.
   - With `@click.option("--json", conflicts_with=["csv"])` and `@click.option("--csv")`, running `--json --csv x` fails.
   - If `--json` is given on the command line and `CSV=x` is set in the environment (for `--csv`, via `envvar` or `auto_envvar_prefix`), it also fails.
   - If both come from environment variables, it also fails.
5. A value whose source is `DEFAULT`, `DEFAULT_MAP` or `PROMPT` never counts as given and never causes a conflict.
   - If `--csv` only has a `default=...` and `--json` is passed, there is no error.
   - If `--csv` only has a `default_map` entry and `--json` is passed, there is no error.
   - If both have only defaults, there is no error.
6. The check is symmetric. When only one side declares `conflicts_with`, the conflict is detected whichever option appears first on the command line. For example, `--csv x --json` and `--json --csv x` both fail.
7. If both sides declare each other, a single conflicting invocation produces exactly one error message, not two.
8. On conflict, Click raises `click.UsageError` (via the usual usage-error path). In `CliRunner`, `result.exit_code == 2`. The output contains the usual `Usage:` line and `Try '<prog> --help' for help.`, followed by `Error: Option '--json' cannot be used with '--csv'.`
   - Each option is named by its declared primary option strings in single quotes, joined by ` / ` when there are several, in declaration order. This is the same format Click uses elsewhere in error messages for a parameter (`Parameter.get_error_hint`, which uses the option strings in `opts` only). For an option declared as `-j/--json`, the name is `'-j' / '--json'`.
   - For a boolean flag declared with a secondary (off) form, such as `--shout/--no-shout`, the secondary option strings are left out. The name is `'--shout'` only, not `'--shout' / '--no-shout'`. This applies whichever form was actually used on the command line.
   - The declaring option comes first in the sentence and the named option second.
   - If the named parameter is an argument (no option strings), it is named by its human-readable name in the form Click uses for arguments in error messages, which is the upper-case metavar. For an argument declared as `path`, that is `'PATH'`, not `'path'`.
9. A name in `conflicts_with` that matches no parameter on the same command raises `TypeError` when the command is invoked (for example through `CliRunner.invoke` or `main()`). This happens even if the declaring option was not given. The message includes the unknown name in quotes (for example `'nope'`). The rest of the message text is not specified. `--help` is not affected: help is eager and exits before this check.
10. A name that refers to the declaring parameter itself is also a mismatch with intent. It raises `TypeError` in the same way, with the message including the name in quotes.
11. Conflicts are checked after all parameters of the command have been processed, so every callback of every parameter (including the conflicting ones) has already run when the error is raised. Side effects from those callbacks, such as `click.echo` output, are therefore visible. A conflict error appears before the command callback runs, and the command callback never runs when there is a conflict.
12. A failure raised by a parameter callback or by type conversion is reported as before and takes precedence, because it happens during processing. A conflict is only reported if processing finished without error.
13. Flags count as given when set from the command line or environment, including the secondary (off) form. With `@click.option("--shout/--no-shout", conflicts_with=["quiet"])` and `--quiet`, running `--no-shout --quiet` fails just as `--shout --quiet` does.
14. Flags and options that only have their default value (flag not passed) never conflict, even when the default is `True`.
15. Multiple names: `conflicts_with=["a", "b"]` reports a conflict if any named parameter was given. If several conflict at once, the error names the declaring option and the first conflicting parameter in the order listed in `conflicts_with`. Only one error is raised.
16. `multiple=True` options, `count=True` options and `nargs>1` options count as given when they have a value from the command line or environment, subject to criterion 4.
17. Conflicts are only checked between parameters of the same command. A parameter on a parent group is not looked up from a subcommand's `conflicts_with`. Naming it raises `TypeError` as in criterion 9.
18. When `Context.resilient_parsing` is true (for example during shell completion), no conflict error is raised.
19. `conflicts_with` appears in `Option.to_info_dict()` under the key `"conflicts_with"`. It is a list of the names, or `None` when not set (including when an empty list or tuple was given). All other keys are unchanged.
20. Existing behaviour (required checks, missing-parameter errors, `--help`, eager options, deprecated options, prompts) is unchanged for options that don't use `conflicts_with`.
21. Order relative to other usage errors: the conflict check happens as part of the same processing step as criterion 11, which is before Click reports an "unexpected extra argument" usage error for surplus positional arguments. If an invocation has both a conflict and surplus positional arguments, the conflict error is the one reported. A conflict error is reported ahead of that extra-argument error, never after it.

## Public interface
- `click.option(*param_decls, conflicts_with: Sequence[str] | None = None, **attrs)`. The decorator forwards the keyword to `click.Option`.
- `click.Option.__init__(..., conflicts_with: Sequence[str] | None = None, ...)` in `src/click/core.py`.
- The value is stored as the public attribute `Option.conflicts_with`, normalised to a list of names, or to `None` when not set or when an empty list or tuple is given.
- No new top-level exports. `click.Option` and `click.option` already exist.
- Errors: `click.UsageError` (exit code 2) for a conflict, and the built-in `TypeError` for an unknown name.

## Examples

Basic conflict:
```python
import click
from click.testing import CliRunner

@click.command()
@click.option("--json", "json_", is_flag=True, conflicts_with=["csv"])
@click.option("--csv", is_flag=True)
def export(json_, csv):
    click.echo("ok")

r = CliRunner()
r.invoke(export, ["--json"]).output          # "ok\n", exit_code 0
r.invoke(export, ["--csv"]).output           # "ok\n", exit_code 0
res = r.invoke(export, ["--csv", "--json"])
res.exit_code                                 # 2
res.output
# Usage: export [OPTIONS]
# Try 'export --help' for help.
#
# Error: Option '--json' cannot be used with '--csv'.
```

Parameter name versus option string, with an environment variable:
```python
@click.command()
@click.option("--output-json", "as_json", is_flag=True, conflicts_with=["as_csv"])
@click.option("--output-csv", "as_csv", is_flag=True, envvar="AS_CSV")
def cmd(as_json, as_csv): ...

CliRunner().invoke(cmd, ["--output-json"], env={"AS_CSV": "1"}).exit_code   # 2
```

Defaults never conflict:
```python
@click.command()
@click.option("--a", conflicts_with=["b"])
@click.option("--b", default="x")
def cmd(a, b):
    click.echo(f"{a} {b}")

CliRunner().invoke(cmd, ["--a", "1"]).output   # "1 x\n"
```

Unknown name:
```python
@click.command()
@click.option("--a", conflicts_with=["nope"])
def cmd(a): ...

res = CliRunner().invoke(cmd, [])
type(res.exception)   # TypeError, message mentions 'nope'
```

Secondary flag form:
```python
@click.command()
@click.option("--shout/--no-shout", conflicts_with=["quiet"])
@click.option("--quiet", is_flag=True)
def cmd(shout, quiet): ...

res = CliRunner().invoke(cmd, ["--no-shout", "--quiet"])
res.exit_code   # 2
# Error: Option '--shout' cannot be used with '--quiet'.
```

Argument as the named parameter:
```python
@click.command()
@click.option("--a", conflicts_with=["path"])
@click.argument("path", required=False)
def cmd(a, path): ...

res = CliRunner().invoke(cmd, ["--a", "1", "file.txt"])
res.exit_code   # 2
# Error: Option '--a' cannot be used with 'PATH'.
```

## Out of scope
- Option groups, "at least one of" or "exactly one of" requirements, and dependencies such as `requires`.
- Conflicts involving the values of options (only whether they were given).
- Checking conflicts across a group and its subcommands.
- Changing how conflicts are shown in `--help`.
- Accepting option strings (`--csv`) in place of parameter names.
- Configurable error text or localisation changes beyond the standard `_()` translation of the message.
- Applying the same keyword to `click.Argument`.
