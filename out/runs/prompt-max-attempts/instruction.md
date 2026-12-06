# Limit retries on invalid prompt input with `max_attempts`

## Background
`click.prompt()` and `click.confirm()` ask again after every invalid answer and never give up. If a script or test pipes in bad or too little input, the program loops until the input stream ends or a person interrupts it. The only way out is end-of-input or an interrupt, and neither is a deliberate "too many tries" failure. Options declared with `prompt=True` have the same problem. Users want a bounded number of retries, as in `sudo`'s three password tries, so that non-interactive misuse fails fast.

## User story
As a CLI author, I want to cap how many invalid answers a prompt or confirmation accepts, so that scripts and tests that feed wrong input fail quickly with a clear message instead of hanging.

## Acceptance criteria

**Default behaviour**
1. `max_attempts` defaults to `None`. With `None`, `prompt()` and `confirm()` retry without limit and behave exactly as before this feature.
2. Omitting `max_attempts` and passing `max_attempts=None` are equivalent. An option's `prompt_max_attempts` has the same default and the same equivalence.

**Validation**
3. `max_attempts` must be `None` or an `int` that is at least 1. Any other value raises `ValueError`. This includes `0`, negative integers, floats (even `2.0`), strings (even `"3"`), and booleans (`True` and `False`, which are not accepted as counts).
4. For `click.prompt` and `click.confirm`, the `ValueError` is raised before anything is written or read. No prompt text is shown and no input is consumed.
5. `max_attempts=1` is valid. The first invalid answer ends the prompt.

**`click.prompt` counting**
6. Each answer that fails conversion (by `type`, or by a `value_proc` that raises `click.UsageError` or a subclass such as `BadParameter`) uses up one attempt.
7. When `confirmation_prompt` is set, each confirmation mismatch uses up one attempt. If the first answer fails conversion, that counts as one attempt and the confirmation prompt is not shown for it.
8. A successful answer returns the converted value at once, even if it is the last permitted attempt. With `max_attempts=N`, `N-1` failures followed by a valid answer return normally.
9. An empty answer when a `default` is set falls back to the default. If the default converts successfully, it uses up no attempt.
10. An empty answer when no `default` is set is not an invalid answer. The prompt asks again without printing an error, as today, and it uses up no attempt.
11. When `confirmation_prompt` is set, an empty confirmation that follows an empty first answer (the existing "both empty" behaviour) is not a mismatch and uses up no attempt.
12. Attempts are counted per call. Nothing carries over between calls.

**`click.confirm` counting**
13. Each answer that is not one of `y`, `yes`, `n`, `no` (case-insensitive, surrounding whitespace ignored) uses up one attempt. These answers print `Error: invalid input`.
14. An empty answer when `default` is `True` or `False` is valid, returns the default, and uses up no attempt.
15. An empty answer when `default=None` is invalid today and prints `Error: invalid input`. It uses up one attempt.
16. A valid `n`/`no` answer with `abort=True` raises `Abort` as before. That is not an invalid answer and it prints no "too many" message.

**Failure reporting**
17. The existing per-attempt error message is still printed before the next prompt. For `prompt` this is the conversion error (`Error: <message>`) or `Error: The two entered values do not match.`. For `confirm` it is `Error: invalid input`. These messages go to the stream they go to today (stdout, or stderr when `err=True`). The hidden-input masking of messages stays unchanged.
18. After the last permitted attempt fails, that attempt's error message is printed first. Then the text `Error: too many invalid attempts.` is written, followed by a newline, to **stderr**. This happens whatever the `err` argument is. No further prompt is shown and no further input is read.
19. Right after that, `click.Abort` is raised. The exception carries no message. Inside a standalone command, the usual handling prints `Aborted!` to stderr and exits with code 1.
20. `Error: too many invalid attempts.` is printed exactly once per failed call, and never when the call succeeds or is aborted by interrupt or end-of-input. End-of-input (`EOFError`) or `KeyboardInterrupt` still raises `Abort` immediately, as today, without the "too many" message.

**Options**
21. `click.Option` and `@click.option` accept `prompt_max_attempts` (`int | None`, default `None`). It is used when the option prompts for its value. It is passed to the underlying `prompt` call as `max_attempts`.
22. For an option that is a boolean flag and prompts, `prompt_max_attempts` is passed to the underlying `confirm` call as `max_attempts`.
23. The rules in criteria 3 and 5 apply to `prompt_max_attempts`. An invalid value raises `ValueError` as soon as the call `click.Option(...)` or `click.option(...)` is evaluated. This is the call itself, before the object it returns is applied to a function as a decorator. It does not wait until the decorator is applied to a function or until the command is invoked.
24. An option whose value is supplied on the command line, from an environment variable, or from the context's `default_map` does not prompt, so it is unaffected by `prompt_max_attempts`. An option that does not prompt at all (`prompt` not set) is likewise unaffected. An option that prompts and has its own `default` still shows the prompt, and the default is only used when the answer is empty (criterion 9). The `default` does not by itself skip the prompt, and `prompt_max_attempts` applies to that prompt as usual.
25. When an option's prompt exhausts its attempts, the failure is the same as in criteria 18-19: the "too many" message, then `Abort`. For a command run normally this means `Aborted!` and exit code 1.
26. `prompt_max_attempts` is ignored when the option does not prompt (`prompt` not set), but it is still validated under criterion 23.
27. `prompt_max_attempts` is a keyword argument of `Option` only. It has no effect on `Argument`. Passing it to `Argument` raises `TypeError` (unexpected keyword argument).

**Unchanged behaviour**
28. All other parameters of `prompt`, `confirm` and `Option`, their output, return values and exceptions are unchanged when `max_attempts` is `None` or not exhausted.

## Public interface
- `click.prompt(text, default=None, hide_input=False, confirmation_prompt=False, type=None, value_proc=None, prompt_suffix=": ", show_default=True, err=False, show_choices=True, max_attempts: int | None = None)`
  - Lives in `click.termui`. It is exported as `click.prompt` (already exported). `max_attempts` is a new trailing keyword parameter. It is documented with `.. versionadded:: 8.6`.
  - Returns the converted value, as today. Raises `ValueError` for an invalid `max_attempts`. Raises `click.Abort` when attempts are exhausted.
- `click.confirm(text, default=False, abort=False, prompt_suffix=": ", show_default=True, err=False, max_attempts: int | None = None)`
  - Lives in `click.termui`. It is exported as `click.confirm`. It returns `bool`. It raises `ValueError` and `click.Abort` as above.
- `click.Option(..., prompt_max_attempts: int | None = None)` and `@click.option(..., prompt_max_attempts=...)`
  - `Option` lives in `click.core`. The decorator lives in `click.decorators`. The attribute is stored on the option as `prompt_max_attempts`.
- Failure text: `Error: too many invalid attempts.` (stderr). Exception: `click.Abort`.

## Examples

Conversion failures (default `err=False` for the per-attempt errors):
```python
import click

@click.command()
def cli():
    age = click.prompt("Age", type=int, max_attempts=2)
    click.echo(f"age={age}")
```
Input `a\nb\n`. `result.exit_code == 1`, `result.output`:
```
Age: a
Error: 'a' is not a valid integer.
Age: b
Error: 'b' is not a valid integer.
Error: too many invalid attempts.
Aborted!
```
`result.stderr` contains the last two lines.

Success within the limit. The same command with input `a\n7\n`, `exit_code == 0`:
```
Age: a
Error: 'a' is not a valid integer.
Age: 7
age=7
```

Default does not use up an attempt. With `click.prompt("Name", default="x", max_attempts=1)` and input `\n`, it returns `"x"`. Nothing is printed except the prompt `Name [x]: `.

Mismatched confirmation. With `click.prompt("Password", hide_input=True, confirmation_prompt=True, max_attempts=1)` and input `a\nb\n`, the output includes `Error: The two entered values do not match.`, then `Error: too many invalid attempts.`, then `Aborted!`. The exit code is 1.

Confirm:
```python
@click.command()
def cli():
    click.confirm("Continue?", max_attempts=2)
```
Input `x\nmaybe\n` gives exit code 1 and:
```
Continue? [y/N]: x
Error: invalid input
Continue? [y/N]: maybe
Error: invalid input
Error: too many invalid attempts.
Aborted!
```

Option:
```python
@click.command()
@click.option("--n", prompt=True, type=int, prompt_max_attempts=1)
def cli(n):
    click.echo(n)
```
Input `x\n` gives exit code 1 and:
```
N: x
Error: 'x' is not a valid integer.
Error: too many invalid attempts.
Aborted!
```
Input `5\n` prints `N: 5` then `5`, with exit code 0.

Validation:
```python
click.prompt("x", max_attempts=0)         # ValueError
click.confirm("x", max_attempts=1.0)      # ValueError
click.option("--n", prompt=True, prompt_max_attempts=-1)  # ValueError, raised by this call itself
click.Argument(["n"], prompt_max_attempts=1)  # TypeError (unexpected keyword argument)
```

## Out of scope
- A default limit other than `None`, or a global or environment-based setting.
- Changing the wording of existing error messages, the `Aborted!` handling, or the exit code.
- A custom message or custom exception for exhaustion, or a configurable stream for the "too many" message.
- Delays or back-off between attempts.
- Limiting the silent re-asks after an empty answer that has no default.
- Other prompting helpers (`getchar`, `edit`, pagers, and similar), and `Argument` prompting.
