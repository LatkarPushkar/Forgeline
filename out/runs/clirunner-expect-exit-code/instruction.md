# `CliRunner.invoke(..., expected_exit_code=...)` asserts the exit status with a useful failure message

## Background
A Click test usually checks `assert result.exit_code == 0`. When that fails, pytest shows only `assert 1 == 0`. The output and the traceback of the exception that caused the failure are hidden in the `Result` object. The test author then has to print `result.output` and `result.exc_info` by hand to see what happened. `CliRunner.invoke` offers no built-in way to state the expected exit status and get a diagnostic failure.

## User story
As a developer writing tests for a Click application, I want to tell `CliRunner.invoke` which exit code I expect, so that a mismatch fails the test with the command's output and any unexpected exception's traceback in the message, and I don't need extra debugging code.

## Acceptance criteria

1. `CliRunner.invoke` accepts a new keyword argument `expected_exit_code`. Its default is `None`.
2. With `expected_exit_code=None` (omitted or passed explicitly), no exit-code check runs. `invoke` returns the `Result` for any exit code, as it does today, and never raises `AssertionError` because of the exit code.
3. When `expected_exit_code` is an `int` and equals the command's actual exit code, `invoke` returns the normal `Result`. Every attribute of that `Result` is identical to what it would be without the argument.
4. `expected_exit_code=0` is a real expectation and is not treated like `None`. A command that exits with 1 and is invoked with `expected_exit_code=0` raises `AssertionError`.
5. When `expected_exit_code` is an `int` that differs from the actual exit code, `invoke` raises `AssertionError`.
6. The message of that `AssertionError` contains:
   1. the expected exit code and the actual exit code, as decimal integers;
   2. the captured standard output of the command;
   3. the captured standard error of the command;
   4. when `result.exception` is not `None` and is not a `SystemExit`, the full traceback of that exception as produced by `traceback.format_exception`. It begins with "Traceback (most recent call last):" and ends with the exception type name and message (for example "ValueError: kaboom").
7. When the exit code mismatches and the command ended through `SystemExit` (for example `sys.exit(2)` or `ctx.exit(2)`), the message contains no traceback section. That means the message must not contain the word "Traceback". The message must also not mention "SystemExit".
8. When the exit code mismatches and the command ended with a normal exit and `result.exception` is `None` (for example a command that exits 0 when 1 was expected), the message contains no traceback section. That means the message must not contain the word "Traceback". It still contains the expected and actual codes and the captured stdout and stderr.
9. When stdout or stderr is empty, the message still states the expected and actual codes. It does not fail while building the message.
10. `expected_exit_code` is checked against the same value as `Result.exit_code`:
    1. an uncaught exception under `catch_exceptions=True` counts as exit code 1;
    2. `SystemExit` with a non-integer code (such as a string) counts as exit code 1;
    3. `SystemExit(None)` counts as 0.
11. With `catch_exceptions=True` (the runner's default, or passed explicitly to `invoke`), an unhandled exception in the command counts as exit code 1. The check then runs against that code. For example, `expected_exit_code=0` raises `AssertionError` whose message includes the traceback. `expected_exit_code=1` returns the `Result`.
12. With `catch_exceptions=False`, an unhandled non-`SystemExit` exception propagates out of `invoke` as it does today. It is not replaced by an `AssertionError`, and no exit-code check runs for that call. `SystemExit` is still converted to a result and checked normally.
13. The `catch_exceptions` value taken from the `CliRunner` constructor works the same way as one passed to `invoke`.
14. The check runs after the invocation has finished and the streams have been captured. The expected code is not validated before the command runs. The command always runs, including when the expectation turns out to be wrong.
15. `Result` gains a method `check_exit_code(code)`.
    1. If `code` equals `result.exit_code`, it returns the same `Result` object (`result.check_exit_code(0) is result`).
    2. If `code` differs from `result.exit_code`, it raises `AssertionError` with the same message content as criteria 5–9.
    3. Because it returns the `Result`, calls can be chained, for example `runner.invoke(cli).check_exit_code(0).output`.
16. `invoke(..., expected_exit_code=N)` behaves the same as `invoke(...)` followed by `.check_exit_code(N)`. The `AssertionError` messages from the two are identical: `str(err)` is equal for both forms.
17. `check_exit_code` can be called repeatedly on the same `Result`. It does not modify the `Result`. A failed check does not change `exit_code`, `exception`, `output`, `stdout` or `stderr`.
18. `expected_exit_code` is a named parameter of `invoke`. It is not forwarded to `Command.main` as part of `**extra`. A command invoked with `expected_exit_code=...` does not receive an unexpected-keyword error because of it.
19. Existing behaviour is unchanged for calls that do not use `expected_exit_code` or `check_exit_code`. This includes `exit_code`, `exception`, `exc_info`, `return_value`, `output`, `stdout`, `stderr`, `catch_exceptions` handling and the handling of `**extra`.

## Public interface

- **Module and class:** `click.testing.CliRunner.invoke` in `src/click/testing.py`. It gets one new keyword parameter:
  - `expected_exit_code: int | None = None`
  - Existing parameters (`cli`, `args`, `input`, `env`, `catch_exceptions`, `color`, `**extra`) keep their names, order and defaults.
  - Return type: `Result`.
  - Raises: `AssertionError` on an exit-code mismatch.
- **Module and class:** `click.testing.Result.check_exit_code(code: int) -> Result`
  - Returns `self` on a match. Raises `AssertionError` on a mismatch.
- **Exports:** no new top-level name. `CliRunner` and `Result` stay importable as `click.testing.CliRunner` and `click.testing.Result`.
- **Docs:** the `invoke` and `Result` docstrings document the new parameter and method with a `versionadded` note. `CHANGES.rst` gets an entry.

## Examples

The examples below use this program:

```python
import click
from click.testing import CliRunner

@click.command()
@click.argument("name")
def hello(name):
    click.echo(f"Hello {name}")

runner = CliRunner()
```

**Match returns the Result**
```python
result = runner.invoke(hello, ["World"], expected_exit_code=0)
result.output      # 'Hello World\n'
result.exit_code   # 0
```

**No check by default**
```python
result = runner.invoke(hello, [])   # missing argument
result.exit_code   # 2, no exception raised
```

**Mismatch with usage error**
```python
runner.invoke(hello, [], expected_exit_code=0)
# AssertionError. The message contains: expected exit code 0, actual 2,
# the captured stderr ("Usage: hello [OPTIONS] NAME ... Missing argument 'NAME'."),
# and no traceback section (no "Traceback", no "SystemExit"), because the command ended with SystemExit.
```

**Expecting a non-zero code**
```python
result = runner.invoke(hello, [], expected_exit_code=2)   # returns the Result
```

**Unexpected exception, catch_exceptions=True**
```python
@click.command()
def boom():
    click.echo("starting")
    raise ValueError("kaboom")

runner.invoke(boom, expected_exit_code=0)
# AssertionError. The message contains: expected 0, actual 1, the stdout "starting",
# and the full traceback from traceback.format_exception, beginning with
# "Traceback (most recent call last):" and ending with "ValueError: kaboom".

runner.invoke(boom, expected_exit_code=1)   # returns the Result
```

**Exception propagates with catch_exceptions=False**
```python
runner.invoke(boom, catch_exceptions=False, expected_exit_code=0)
# raises ValueError("kaboom") directly, not AssertionError
```

**After-the-fact and chaining**
```python
runner.invoke(hello, ["Ada"]).check_exit_code(0).output   # 'Hello Ada\n'

result = runner.invoke(hello, [])
result.check_exit_code(1)
# AssertionError (expected 1, actual 2, stderr included)
```

## Out of scope
- Any other `CliRunner` change, including `context_settings` and `^D`/`^Z` echoing.
- Validating that `expected_exit_code` is an `int`, or accepting several codes or ranges.
- Changing how `exit_code`, `exception` or `exc_info` are computed.
- Colour or special formatting of the failure message.
- Adding the parameter to `CliRunner.__init__`. The expectation is per call only.
- Pytest plugins, fixtures or `assert` rewriting.
