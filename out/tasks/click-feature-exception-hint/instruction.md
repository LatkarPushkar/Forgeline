# `ClickException(hint=...)` adds a "Hint:" line to error output

## Background
When a command fails with a `ClickException`, Click prints one line, `Error: <message>`. A usage error also prints the usage and "Try ... --help" lines first. An author who wants to tell the user how to fix the problem has to put that advice into the message itself. That mixes what went wrong with what to do next, and it changes the message text that `format_message()` and `str(exc)` return. Click has no way to attach a separate, styled remedy to an error.

## User story
As a command-line application author, I want to attach an optional hint to any Click exception so that users see a distinct "Hint:" line with advice on how to fix the problem, without my having to put that advice in the error message.

## Acceptance criteria

### Construction and storage
1. `ClickException` accepts an optional keyword argument `hint` (default `None`). `ClickException("m", hint="h").hint == "h"`.
2. Without a hint, `ClickException("m").hint is None`.
3. `hint` is keyword-only on every `ClickException` subclass in `click.exceptions`, so it cannot be passed positionally. Every subclass stores the value as the attribute `hint`. The subclasses are `UsageError`, `BadParameter`, `MissingParameter`, `NoSuchOption`, `NoSuchCommand`, `BadOptionUsage`, `BadArgumentUsage`, `NoArgsIsHelpError` and `FileError`.
   - `UsageError("m", ctx, hint="h")` stores `"h"`.
   - `BadParameter("m", ctx=None, param=None, param_hint=None, hint="h")` stores `"h"`. The existing `param_hint` argument still names the parameter. It is unrelated to `hint` and keeps its meaning.
   - `MissingParameter`, `NoSuchOption`, `NoSuchCommand` and `BadOptionUsage` accept `hint=` in addition to their existing parameters, which keep their meaning and order.
   - `BadArgumentUsage` accepts `hint=` like `UsageError`.
   - `NoArgsIsHelpError(ctx, hint=...)` accepts and stores the keyword, but its `show()` output is unchanged. It prints only the help text and never prints a hint line.
4. Existing positional and keyword calls without `hint` behave exactly as before, including the default `exit_code` values.
5. `str(exc)`, `exc.message` and `exc.format_message()` never include the hint. For example, `ClickException("m", hint="h").format_message() == "m"` and `str(...) == "m"`. This holds for every subclass, including `BadParameter` ("Invalid value for ...: m"), `MissingParameter`, `NoSuchOption` and `NoSuchCommand`, whose messages keep their "did you mean" suffix. The text of `format_message()` is unchanged by this feature.

### Output of `show()`
6. `ClickException.show()` with a hint writes two lines to stderr, or to the `file` argument when one is given. The first is `Error: <format_message()>`. The second is `Hint: <hint>`. Each line ends with a newline, and the error line comes before the hint line. Example: `Error: Config not found\nHint: Run 'app init' first.\n`.
7. Without a hint, `show()` output is byte-for-byte identical to the current output. This covers `hint=None`, a missing keyword, and an empty-string hint (`hint=""`). An empty-string hint produces no `Hint:` line, but the attribute still holds `""`.
8. For `UsageError` and its subclasses that have a context, the output order is:
   1. the usage text,
   2. the `Try '<command path> --help' for help.` line (only when the command has a help option, as today),
   3. the blank-line spacing exactly as it is today,
   4. the `Error: ...` line,
   5. the `Hint: <hint>` line last.

   Without a hint, the output is unchanged.
9. For a `UsageError` with no context (`ctx=None`), `show()` prints only `Error: <message>` followed by `Hint: <hint>`. There is no usage line and no "Try" line.
10. For `BadParameter` and `MissingParameter`, the error line uses their formatted message (such as `Invalid value for '--count': ...`). The hint line follows it, and `param_hint` never appears on the hint line.
11. A hint containing several lines is printed as given. The text `Hint: ` precedes the first line, and no further prefix or indentation is added to later lines.
12. `Hint:` is the label for the prefix. It is looked up through the same translation mechanism as `Error:`. The hint line is produced as `_("Hint: {hint}").format(hint=exc.hint)`, using the gettext alias `_` imported in `click.exceptions`, mirroring `_("Error: {message}")`. The msgid is exactly `"Hint: {hint}"`. In the default untranslated locale the text is exactly `Hint: `, followed by the hint text.
13. For `FileError`, the hint line follows `Error: Could not open file '<name>': <reason>`. See criterion 19 for the hint's source.

### Color
14. When color is on, the hint line is styled dim, meaning ANSI dim (`\x1b[2m`) with a reset (`\x1b[0m`) at the end. The whole line, "Hint:" prefix included, is dim, and the newline comes after the reset. For example, `\x1b[2mHint: Run 'app init' first.\x1b[0m\n`. The error line keeps its current styling, which is none.
15. Applying `click.unstyle` to the whole stderr output with color on gives exactly the plain text of criteria 6 and 8. For example, `unstyle` removes the dim codes and leaves `Hint: Run 'app init' first.`.
16. When color is off, the output has no ANSI escape sequences and equals the plain text of criteria 6 and 8. Color is off when `color=False` is passed to the runner or context, or when the output stream is not a terminal and color is not forced. For a `UsageError` with a context, the hint line uses the context's `color` setting. For every other exception, including a `UsageError` with `ctx=None`, the hint line uses the color setting resolved when the exception was constructed (`show_color`). The error line of a `UsageError` with `ctx=None` is unchanged from today, which is echoed with automatic color detection.
17. With `CliRunner`, `color=False` is the default, so output captured by default is plain text. `CliRunner.invoke(..., color=True)` keeps the dim codes in the captured output.

### Exit codes and flow
18. Exit codes are unchanged by `hint`. They stay 1 for `ClickException`, `FileError` and any subclass that does not override the code. They stay 2 for `UsageError` and its subclasses, including `BadParameter`, `MissingParameter`, `NoSuchOption`, `NoSuchCommand`, `BadOptionUsage` and `BadArgumentUsage`. Raising an exception with a hint from a command callback in standalone mode prints the hint and exits with that code. In `standalone_mode=False` the exception propagates unchanged and `exc.hint` is still available. The hint is not printed in that mode, because `show()` is not called.

### FileError
19. `FileError(filename, hint=None, *, fix_hint=None)` keeps its existing second positional parameter `hint`. That parameter is still the reason that is placed in the message, and its behavior is unchanged. A `None` reason still gives the message `unknown error`, and the message is still `Could not open file '<name>': <reason>`.
20. The new keyword `fix_hint` is the remedy shown on the `Hint:` line. It is stored as `exc.hint`, so `FileError("a.txt", "no such file", fix_hint="Check the path.").hint == "Check the path."`. `format_message()` still contains only the reason. Without `fix_hint`, `exc.hint is None`. In particular, the positional reason is never mistaken for the hint, and `FileError("a.txt", "denied").hint is None`.
21. The `fix_hint` keyword is keyword-only. Its output behavior otherwise follows criteria 6, 7 and 14–16.

### Subclassing
22. A user subclass of `ClickException` that overrides `__init__` and calls `super().__init__(message, hint=...)` gets the hint behavior. A user subclass that overrides `format_message()` gets the overridden text on the error line and the hint on the hint line. A user subclass that does not accept or pass `hint` still works as it does today and has `exc.hint is None`.

## Public interface
- Module `click.exceptions`. The classes are already exported on the `click` package under the same names (`click.ClickException`, `click.UsageError`, `click.BadParameter`, `click.MissingParameter`, `click.NoSuchOption`, `click.FileError` and so on). No new top-level name is added.
- `ClickException.__init__(self, message: str, *, hint: str | None = None) -> None`. The instance gets the public attribute `hint: str | None`.
- `UsageError.__init__(self, message: str, ctx: Context | None = None, *, hint: str | None = None)`.
- `BadParameter.__init__(self, message, ctx=None, param=None, param_hint=None, *, hint: str | None = None)`.
- `MissingParameter.__init__(self, message=None, ctx=None, param=None, param_hint=None, param_type=None, *, hint: str | None = None)`.
- `NoSuchOption.__init__(self, option_name, message=None, possibilities=None, ctx=None, *, hint: str | None = None)`.
- `NoSuchCommand.__init__(self, command_name, message=None, possibilities=None, ctx=None, *, hint: str | None = None)`.
- `BadOptionUsage.__init__(self, option_name, message, ctx=None, *, hint: str | None = None)`.
- `BadArgumentUsage` has the same signature as `UsageError`.
- `NoArgsIsHelpError.__init__(self, ctx, *, hint: str | None = None)`.
- `FileError.__init__(self, filename: str, hint: str | None = None, *, fix_hint: str | None = None)`. Here `hint` is the positional reason, and `exc.hint` holds the value of `fix_hint`.
- `show(self, file=None)` keeps its signature on all of these classes.
- The hint line is built as `_("Hint: {hint}").format(hint=exc.hint)`, with `_` being the gettext function already imported in `click.exceptions`.

## Examples

**1. Plain `ClickException` with a hint**
```python
import click
from click.testing import CliRunner

@click.command()
def cli():
    raise click.ClickException("Config not found", hint="Run 'app init' first.")

r = CliRunner().invoke(cli, [])
# r.exit_code == 1
# r.output ==
# Error: Config not found
# Hint: Run 'app init' first.
```
This assumes `CliRunner` with stderr mixed into `output`, as in the default runner. With `color=True` on the runner, `r.output` is `Error: Config not found\n\x1b[2mHint: Run 'app init' first.\x1b[0m\n`, and `click.unstyle(r.output)` gives the plain text shown above.

**2. Without a hint, unchanged**
```python
raise click.ClickException("Config not found")
# exit code 1, output: Error: Config not found
```

**3. `UsageError` with a hint**
```python
@click.command()
def cli():
    ctx = click.get_current_context()
    raise click.UsageError("Need a target.", ctx, hint="Pass --target NAME.")

r = CliRunner().invoke(cli, [])
# r.exit_code == 2
# r.output ==
# Usage: cli [OPTIONS]
# Try 'cli --help' for help.
#
# Error: Need a target.
# Hint: Pass --target NAME.
```

**4. `BadParameter` in a callback**
```python
def check(ctx, param, value):
    if value < 1:
        raise click.BadParameter("must be positive", hint="Use a value of 1 or more.")
    return value

@click.command()
@click.option("--count", type=int, callback=check)
def cli(count): ...

r = CliRunner().invoke(cli, ["--count", "0"])
# r.exit_code == 2
# r.output ==
# Usage: cli [OPTIONS]
# Try 'cli --help' for help.
#
# Error: Invalid value for '--count': must be positive
# Hint: Use a value of 1 or more.
```

**5. `FileError` with a reason and a fix hint**
```python
raise click.FileError("a.txt", "no such file", fix_hint="Check the path.")
# exit code 1
# Error: Could not open file 'a.txt': no such file
# Hint: Check the path.
```

**6. Message and hint stay separate**
```python
e = click.ClickException("m", hint="h")
assert e.format_message() == "m" and str(e) == "m" and e.hint == "h"
```

## Out of scope
- Hints for exceptions that are not `ClickException` subclasses, such as `Abort` and `Exit`.
- Automatic hints that Click generates itself. Examples are the "Did you mean" suggestions and any hint added by `Context.fail`.
- A new `Context.fail(..., hint=...)` parameter.
- Hint support in help text, prompts or the `Parameter` and `Option` constructors.
- Configurable hint styling, such as a different color or label text.
- Wrapping long hints, indenting or reformatting multi-line hints, and Markdown or rich formatting inside hints.
- Showing the hint when `standalone_mode=False`.
- Translating the hint text itself. Only the `Hint:` label is translatable.
- Changes to exit codes or to the text of existing error messages.
