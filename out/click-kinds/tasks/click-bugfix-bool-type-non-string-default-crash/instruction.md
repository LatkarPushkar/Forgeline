# BoolParamType crashes with AttributeError on an integer default such as 1 or 0

## Summary
Converting a non-string value that is not a real `bool`, such as the integer `1` or `0`, with the boolean parameter type raises a raw `AttributeError` instead of returning a boolean or reporting a normal usage error.

## Steps to reproduce
I confirmed this by reading the code at release 8.5.1. I did not run it, because the sandbox refused the run command. In that code, the boolean conversion passes any non-`bool` value to a helper that calls `.strip()` on it.

Smallest call:

```python
import click
click.BOOL.convert(1, None, None)
```

Smallest command:

```python
import click
from click.testing import CliRunner

@click.command()
@click.option("--x", type=bool, default=1)
def cli(x):
    click.echo(repr(x))

result = CliRunner().invoke(cli, [])
print(result.exit_code, repr(result.exception))
```

## Actual behaviour
- `click.BOOL.convert(1, None, None)` raises `AttributeError: 'int' object has no attribute 'strip'`.
- `click.BOOL.convert(0, None, None)` raises the same error.
- The `cli` command above, run with no arguments, ends with exit code 1. `result.exception` is that `AttributeError`. Nothing is printed and no usage error is shown.
- Any other non-string value, such as `2`, `1.5` or `object()`, produces the same `AttributeError`.
- Calling the string-to-boolean helper directly with a non-string value that is not a `bool` raises the same error.

## Expected behaviour
- Integer `1` and `0` mean true and false, as older Click versions accepted (they accepted values equal to `True` or `False`). Writing `default=1` or `default=0` on a boolean option is a common pattern, so it should work.
- Other non-string values are invalid input. They should get the same "is not a valid boolean" usage error as an unrecognized string such as `"maybe"`. A raw traceback from inside Click is always a defect.

## Acceptance criteria
1. `click.BOOL.convert(1, None, None)` returns `True`, and the result `is True` (a real `bool`, not an `int`).
2. `click.BOOL.convert(0, None, None)` returns `False`, and the result `is False`.
3. `click.BOOL.convert(True, None, None)` returns `True` and `click.BOOL.convert(False, None, None)` returns `False`, unchanged from today.
4. A command with `type=bool, default=1` and no value on the command line receives `True`. With `default=0` it receives `False`. The same holds when the option is declared as `type=click.BOOL`.
5. For any other non-`str` value, `click.BOOL.convert` raises `click.BadParameter`, never `AttributeError`. Examples: `2`, `-1`, `1.5`, `0.0`, `None`-like placeholder objects, `object()`, `[1]`.
6. The `BadParameter` message from criterion 5 is the existing text: `{value!r} is not a valid boolean. Recognized values: ...`. The recognized-values list is unchanged, and `value!r` is the repr of the offending value, for example `2 is not a valid boolean.`
7. When such a value reaches a command as a default, the command exits with code 2 and prints the usual usage error. For a default of `2` the output has the form `Error: Invalid value for '--x': 2 is not a valid boolean. Recognized values: ...`. There is no traceback and `result.exception` is only a `SystemExit` with code 2.
8. The string-to-boolean helper `BoolParamType.str_to_bool` returns `None` for a non-`str` value it does not recognize, instead of raising. A real `bool` is still returned unchanged. It returns `True` for `1` and `False` for `0`, as in criteria 1 and 2.
9. String handling is unchanged:
   - Surrounding whitespace is stripped and the text is lower-cased before lookup, so `" YES "` gives `True` and `"Off"` gives `False`.
   - Every key in `bool_states` still maps to its current value, including `"1"`, `"0"` and the empty string (`False`).
   - An unrecognized string such as `"maybe"` still gives the same "not a valid boolean" error.
10. Command-line values (`--x 1`, `--x 0`, `--x true`, `--x no`, `--x banana`) behave exactly as before. Values from environment variables (`auto_envvar_prefix` or `envvar=`) are also unchanged.
11. Flag options (`is_flag=True`, `--flag/--no-flag`) behave as before, including flag defaults of `True` and `False`.

## Public interface
- `click.BOOL` and `click.types.BoolParamType`, specifically `convert(value, param, ctx)` and the static `str_to_bool(value)`.
- `BoolParamType.bool_states` is unchanged.
- No new public names and no signature changes. The return type of `convert` stays `bool`.

## Examples
```python
import click
from click.testing import CliRunner

@click.command()
@click.option("--x", type=bool, default=1)
def cli(x):
    click.echo(repr(x))

r = CliRunner().invoke(cli, [])
# r.exit_code == 0, r.output == "True\n"
```

```python
@click.command()
@click.option("--x", type=bool, default=0)
def cli(x):
    click.echo(repr(x))

r = CliRunner().invoke(cli, [])
# r.exit_code == 0, r.output == "False\n"
```

```python
@click.command()
@click.option("--x", type=bool, default=2)
def cli(x):
    click.echo(repr(x))

r = CliRunner().invoke(cli, [])
# r.exit_code == 2
# "Invalid value for '--x': 2 is not a valid boolean." appears in r.output
# r.exception is SystemExit(2), not AttributeError
```

An explicit command-line value still overrides the default:

```python
r = CliRunner().invoke(cli_with_default_1, ["--x", "no"])
# r.exit_code == 0, r.output == "False\n"
```

Direct calls:

```python
click.BOOL.convert(1, None, None)      # True
click.BOOL.convert(0, None, None)      # False
click.BOOL.convert(True, None, None)   # True
click.BOOL.convert(1.5, None, None)    # raises click.BadParameter
click.BoolParamType.str_to_bool(2)     # None
click.BoolParamType.str_to_bool(1.5)   # None
```

## Out of scope
- Accepting other non-string values as booleans, such as `1.0`, `"2"`, or any other number.
- Changing, extending or making configurable the set of recognized strings in `bool_states`.
- Changing the error message wording or translations.
- Changes to flag-option handling, prompts, or other parameter types.
- Any change to how defaults are chosen or processed other than boolean conversion.
