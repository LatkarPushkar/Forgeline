# An unrecognized env var value for a non-boolean flag is an error instead of being silently ignored

## Background
A flag with an explicit non-boolean `flag_value` (for example `--upper` with `flag_value="upper"`) can be switched on from an environment variable. Today a misspelled or nonsensical value is dropped without notice, and the option uses its default. A boolean flag given the same bad value already fails with a usage error. Ignoring a misconfigured variable is a common cause of surprises in production, so non-boolean flags should reject bad values the way boolean flags do.

## Current behaviour
For a non-boolean flag, the env var value is read in this order:

- A value exactly equal to `flag_value` activates the flag. The option receives `flag_value`.
- A truthy boolean string activates the flag. The option receives `flag_value`.
- A falsy boolean string yields `False`.
- Anything else, such as `maybe`, is treated as if the variable were unset. The option takes its default and no error is shown.

Boolean strings are matched after stripping whitespace and ignoring case.

Example: `--upper` is declared with `envvar="MYAPP_UPPER"`, `flag_value="upper"` and `default=False`. Running with `MYAPP_UPPER=maybe` exits 0 and the option's value is `False`.

A boolean flag (`is_flag=True`, no explicit `flag_value`) with `MYAPP_X=maybe` fails today with exit code 2 and the message `'maybe' is not a valid boolean. Recognized values: ...`. That list is built from all boolean strings Click knows, including the empty-string entry, so it begins with a leading empty item (`, 0, 1, f, ...`).

## Required behaviour
A flag is "non-boolean" here when it has an explicit `flag_value` that is neither `None` nor a boolean. The `flag_value` may be of any other type, such as a string or an integer. A flag whose `flag_value` is `None` or a boolean is treated as a boolean flag and is unchanged. In that case an env var value of `None` or `'None'` follows the boolean flag rules.

When the env var supplies a non-empty value for a non-boolean flag, the value is handled as follows:

1. If it equals `flag_value` exactly, the flag is activated and the option receives `flag_value`. For a `flag_value` that is not a string, the env var text is compared with the string form of `flag_value`, and the match is exact (case and whitespace included). For example, `flag_value=42` matches the env var text `42`. When it matches, the option receives the original `flag_value` (the integer `42`), not the text.
2. Otherwise, if it is a recognized truthy boolean string, the option receives `flag_value`.
3. Otherwise, if it is a recognized falsy boolean string, the option receives `False`.
4. Otherwise, a usage error (`BadParameter`) is raised for that option. The command does not run, and the value does not fall back to the default.

The error message follows this exact template:

`{value!r} is not a valid boolean. Recognized values: {states}. The flag value {flag_value!r} is also accepted.`

- `{value}` is the env var text as given, shown with Python `repr` quoting (for example `'maybe'`).
- `{states}` is the recognized boolean strings, sorted and joined with `, `. **The empty-string entry is left out** of this list. This differs from the boolean flag error, which includes it. The list is exactly `0, 1, f, false, n, no, off, on, t, true, y, yes`.
- The message ends with a full stop after the flag value sentence.
- `{flag_value}` is shown with `repr`, so a string value is quoted (`'upper'`) and an integer is not (`42`).

The error identifies the option the same way other option errors do. When the option has `show_envvar=True` and an `envvar`, the hint includes the env var name, for example `Invalid value for '--upper' (env var: 'MYAPP_UPPER'): ...`.

The same rules apply whether the variable comes from an explicit `envvar=` or from `auto_envvar_prefix`.

## Acceptance criteria
1. **Exact match.** With `flag_value="upper"` and `MYAPP_UPPER=upper`, the option value is `"upper"`, the exit code is 0, and the parameter source is the environment. This is unchanged.
2. **Truthy strings.** Each of `1`, `true`, `yes`, `on`, `t` and `y` (any case, with surrounding whitespace allowed) yields `"upper"`. This is unchanged.
3. **Falsy strings.** Each of `0`, `false`, `no`, `off`, `f` and `n` (any case) yields `False`. This is unchanged. The recognized set is the one used by boolean flags.
4. **Unset or empty.** An absent variable, or one set to the empty string, is treated as unset. The default applies and there is no error. This is unchanged.
5. **Replaced behaviour.** `MYAPP_UPPER=maybe` (or any other non-empty value that is not `flag_value` and not a boolean string) now exits with code 2. Previously it exited 0 with the default. The output contains `Error: Invalid value for '--upper': ` followed by the message `'maybe' is not a valid boolean. Recognized values: 0, 1, f, false, n, no, off, on, t, true, y, yes. The flag value 'upper' is also accepted.` The list has no empty-string entry. The usage line and `Try 'cmd --help'` line are printed as for other `BadParameter` errors.
6. **Whitespace-only value.** A value such as `"   "` is not empty and is not a boolean string, so it now raises the error. It was previously ignored.
7. **Case.** Boolean strings are matched case-insensitively. Comparison against `flag_value` stays exact, so `MYAPP_UPPER=UPPER` is neither the flag value nor a boolean string and raises the error.
8. **show_envvar.** With `show_envvar=True` and an explicit `envvar`, the error hint reads `'--upper' (env var: 'MYAPP_UPPER')`. With several env var names, all of them are listed. Without `show_envvar`, the env var name is not added to the hint.
9. **auto_envvar_prefix.** With `auto_envvar_prefix="MYAPP"` and no explicit `envvar`, `MYAPP_UPPER=maybe` raises the same error with exit code 2. Valid values behave as in criteria 1 to 3.
10. **Multiple env var names.** When `envvar` is a list, the first non-empty variable is the one validated. Later variables are not consulted.
11. **Precedence.** The error is raised only when the env var is the value source. If the flag is given on the command line, the command-line value wins and an invalid env var value is not evaluated. This holds for both the flag and its default, as it does today.
12. **Command line unchanged.** Parsing of `--upper` and of any secondary or negative flags on the command line is unchanged, and `--upper=maybe` is still a usage error as before.
13. **Boolean flags unchanged.** Boolean flags and their error message are unchanged, including the empty-string entry in their list.
14. **Other options unchanged.** Options that are not flags and `count` options are unaffected by this change. The env var behaviour of flags with `multiple=True` is not specified by this change and is not covered by its tests.
15. **Feature switches.** Several flags can share one destination (feature switches). Each flag's env var is validated independently, and an invalid value on any of them raises the error.
16. **Existing tests.** Tests that assert the silent fallback for an unrecognized value are retired or inverted to expect exit code 2. Tests for criteria 1 to 4 must keep passing.
17. **Non-string flag value.** With `flag_value=42` and env var text `42`, the option receives the integer `42` with exit code 0. With the same flag and env var text `foo`, the exit code is 2 and the message ends with `The flag value 42 is also accepted.`
18. **None or boolean flag value.** A flag whose `flag_value` is `None` or a boolean follows the boolean flag rules. The env var text `None` is not matched against `flag_value` and raises the boolean flag error, with its message unchanged.

## Public interface
No new parameters and no signature changes.

Affected behaviour:

- `click.Option` with `is_flag=True` and a non-boolean `flag_value`. The env var is read through `envvar=` or `auto_envvar_prefix`.
- The error raised is `click.BadParameter`, which is a `click.UsageError`, with exit code 2.
- The error text is user-facing and goes through Click's translation mechanism. The wording is the template given under Required behaviour.

## Examples

```python
import click
from click.testing import CliRunner

@click.command()
@click.option("--upper", "mode", flag_value="upper", envvar="MYAPP_UPPER",
              show_envvar=True, default="plain")
def cli(mode):
    click.echo(mode)

r = CliRunner()
```

**Exact flag value**
```
r.invoke(cli, env={"MYAPP_UPPER": "upper"})
-> exit_code 0, output "upper\n"
```

**Truthy**
```
r.invoke(cli, env={"MYAPP_UPPER": "YES"})
-> exit_code 0, output "upper\n"
```

**Falsy**
```
r.invoke(cli, env={"MYAPP_UPPER": "0"})
-> exit_code 0, output "False\n"
```

**Empty**
```
r.invoke(cli, env={"MYAPP_UPPER": ""})
-> exit_code 0, output "plain\n"
```

**Unrecognized (new behaviour)**
```
r.invoke(cli, env={"MYAPP_UPPER": "maybe"})
-> exit_code 2
-> output contains:
   Usage: cli [OPTIONS]
   Try 'cli --help' for help.

   Error: Invalid value for '--upper' (env var: 'MYAPP_UPPER'): 'maybe' is not a valid boolean. Recognized values: 0, 1, f, false, n, no, off, on, t, true, y, yes. The flag value 'upper' is also accepted.
```
The command body does not run.

**Command line wins**
```
r.invoke(cli, ["--upper"], env={"MYAPP_UPPER": "maybe"})
-> exit_code 0, output "upper\n"
```

**Non-string flag value**
```python
@click.command()
@click.option("--level", "level", flag_value=42, envvar="MYAPP_LEVEL", default=0)
def cli3(level):
    click.echo(repr(level))
```
```
CliRunner().invoke(cli3, env={"MYAPP_LEVEL": "42"})
-> exit_code 0, output "42\n"

CliRunner().invoke(cli3, env={"MYAPP_LEVEL": "foo"})
-> exit_code 2, message ends "The flag value 42 is also accepted."
```

**auto_envvar_prefix**
```python
@click.command()
@click.option("--upper", "mode", flag_value="upper", default="plain")
def cli2(mode):
    click.echo(mode)

CliRunner().invoke(cli2, auto_envvar_prefix="MYAPP", env={"MYAPP_MODE": "maybe"})
```
The auto-generated variable name is built from the option's parameter name (`MODE`), so this input hits `MYAPP_MODE`, not `MYAPP_UPPER`. The result is exit code 2, with no env var name shown because `show_envvar` is not set. A value of `upper` or `true` gives output `upper`.

## Out of scope
- Command-line parsing of flags.
- Boolean flag behaviour and its message.
- Non-flag options and `count` options.
- Env var behaviour of flags with `multiple=True`.
- Making the set of recognized boolean strings configurable.
- Changing how empty variables are treated.
- Prompt and default-value handling.
- Help output and `show_envvar` display.
- Reading `default_map` and `context.default_map` values.
- A new parameter to opt out of the strict check.
