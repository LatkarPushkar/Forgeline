# confirmation_prompt cannot be passed when the user accepts a non-empty or non-string default

## Summary
When a prompt has both a default and a confirmation prompt, a user who accepts the default by pressing Enter can never pass the confirmation step. An empty confirmation is rejected, and so is typing the default's text when the default is not a string.

## Steps to reproduce
Confirmed at release 8.5.1 by reading the prompt loop. Reproduce with `click.testing.CliRunner`:

```python
import click
from click.testing import CliRunner

@click.command()
def a():
    click.echo(click.prompt("Name", default="bob", confirmation_prompt=True))

@click.command()
def b():
    click.echo(click.prompt("N", default=5, type=int, confirmation_prompt=True))

print(CliRunner().invoke(a, input="\n\n"))        # exit_code 1, Abort
print(CliRunner().invoke(b, input="\n5\n"))       # exit_code 1, Abort
```

The same happens with an option declared as `prompt=True, default="bob", confirmation_prompt=True`.

## Actual behaviour
- **String default, Enter then Enter (`input="\n\n"`):**
  - The first entry is empty, so the default `bob` is used.
  - The empty confirmation is then treated as "no input" and the confirmation prompt is shown again.
  - The input runs out, so the command exits with `Aborted!` (`exit_code == 1`).
  - Output: `Name [bob]: \nRepeat for confirmation: \nRepeat for confirmation: \nAborted!\n`.
- **Non-string default, Enter then `5` (`input="\n5\n"`, `default=5, type=int`):**
  - The first entry is empty, so the default `5` is used.
  - Typing `5` at the confirmation is compared as the string `'5'` against the integer `5`, which never matches.
  - The output is `Error: The two entered values do not match.`, and the whole prompt restarts.
  - This repeats until the input is exhausted, then `Aborted!`.
- **Typing the default's text explicitly:** with `default="bob"`, typing `\nbob\n` works only by accident, because the default is a string.

## Expected behaviour
Accepting the default at the first prompt means the user typed nothing. Confirming that choice should therefore accept either of the following:
- an empty entry, or
- the default's text.

The comparison should only ever be between what the user actually typed, never between typed text and a default of another type. Behaviour for explicitly typed first entries, and for `default=None` or `default=""`, stays as it is today.

## Acceptance criteria
1. With `default="bob"` and `confirmation_prompt=True`, input `"\n\n"` returns `"bob"` and does not abort.
2. With `default=5`, `type=int` and `confirmation_prompt=True`, input `"\n5\n"` returns the integer `5`. Input `"\n\n"` also returns `5`.
3. With `default="bob"`, input `"\nbob\n"` returns `"bob"`.
4. When the first entry was empty and the default was used, a confirmation that is neither empty nor `str(default)` prints `Error: The two entered values do not match.` and restarts from the first prompt. For example, `"\nalice\n\n\n"` ends with `"bob"`, after one error message.
5. When the first entry was non-empty, the confirmation must equal that typed text exactly:
   - Matching text returns the converted value.
   - A different value prints `Error: The two entered values do not match.` and restarts.
   - An empty confirmation re-asks the confirmation prompt without printing the mismatch error.
   - This holds even if the typed text equals the default, or if the typed text equals `str(default)` for a non-string default. For example, with `default=5, type=int`, input `"7\n7\n"` returns `7`. Input `"7\n5\n"` is a mismatch.
6. The comparison is on the raw typed strings. Typing `5` when the default is `5` (non-empty first entry `5`) with confirmation `5` is accepted. Typing `05` and then `5` is a mismatch.
7. `default=None`: an empty first entry keeps asking until input is given, as today. An empty confirmation after a non-empty first entry still re-asks.
8. `default=""` (the existing test): behaviour is identical to today. Empty first entry plus empty confirmation returns `""`. Empty first entry plus non-empty confirmation is a mismatch.
9. All of the above behave the same with `hide_input=True`. Error messages still do not reveal the hidden text.
10. If the default fails conversion (for example, a value rejected by the type), the existing "Error: …" re-prompt behaviour is unchanged and no confirmation is requested for that attempt.
11. A custom `confirmation_prompt="Again"` string behaves the same way and is shown as the confirmation prompt text.
12. An option with `prompt=True, default="bob", confirmation_prompt=True` passes the value `"bob"` to the command when given `"\n\n"`.
13. Without `confirmation_prompt`, prompt behaviour is unchanged.

## Public interface
Unchanged. The affected public names are:
- `click.prompt(..., default=..., confirmation_prompt=...)`
- `click.Option(prompt=..., default=..., confirmation_prompt=...)`

No new parameters. The function signatures and return types stay the same.

## Examples
```python
import click
from click.testing import CliRunner

@click.command()
@click.option("--name", prompt=True, default="bob", confirmation_prompt=True)
def hello(name):
    click.echo(f"Hello {name}")

r = CliRunner().invoke(hello, input="\n\n")
# r.exit_code == 0
# r.output == "Name [bob]: \nRepeat for confirmation: \nHello bob\n"
```

```python
@click.command()
def num():
    click.echo(click.prompt("N", default=5, type=int, confirmation_prompt=True))

CliRunner().invoke(num, input="\n5\n").output
# "N [5]: \nRepeat for confirmation: 5\n"   (exit_code 0)
```

```python
CliRunner().invoke(hello, input="\nalice\n\n\n").output
# "Name [bob]: \nRepeat for confirmation: alice\n"
# "Error: The two entered values do not match.\n"
# "Name [bob]: \nRepeat for confirmation: \nHello bob\n"
```

```python
CliRunner().invoke(hello, input="carol\ndave\ncarol\ncarol\n").output
# first attempt mismatches, prints "Error: The two entered values do not match.", restarts, then "Hello carol"
```

## Out of scope
- Changing how `default=None` or `default=""` behave.
- Changing the wording of the mismatch error or the confirmation prompt text.
- Changing `click.confirm`.
- Changing how defaults are displayed in the prompt (`[bob]`, `show_default`) or how they are converted.
- Adding a new way to skip confirmation.
