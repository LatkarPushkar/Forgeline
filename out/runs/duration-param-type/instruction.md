# `click.Duration` parameter type that parses human durations into `timedelta`

## Background
Timeouts, intervals and retention periods are common CLI inputs. Click has no way to read a value like `90s` or `1h30m`. Authors must write their own parser and error handling for each option, or ask users to type a bare number of seconds. This feature adds a built-in parameter type that converts such strings to `datetime.timedelta` and reports bad input as a normal Click usage error.

## User story
As a CLI author, I want to declare an option as `type=click.Duration()` so that users can write `90s`, `1h30m` or `2d` and my command receives a `timedelta`, without my writing a parser.

## Acceptance criteria

Parsing valid strings:
1. `Duration` converts strings into `datetime.timedelta`. The result is always a `timedelta`, never an int or float.
2. The accepted units are `w` (weeks), `d` (days), `h` (hours), `m` (minutes), `s` (seconds) and `ms` (milliseconds). They are case-insensitive, so `1H`, `1h`, `90S` and `500MS` all work. A week is 7 days.
3. A single unit converts as follows:
   - `"90s"` gives `timedelta(seconds=90)`.
   - `"2d"` gives `timedelta(days=2)`.
   - `"1w"` gives `timedelta(weeks=1)`.
   - `"15m"` gives `timedelta(minutes=15)`.
   - `"250ms"` gives `timedelta(milliseconds=250)`.
4. `m` means minutes and `ms` means milliseconds. `"1m"` is `timedelta(minutes=1)`, and `"1ms"` is `timedelta(milliseconds=1)`.
5. Units can be combined with no separator, in strictly descending order: `w`, `d`, `h`, `m`, `s`, `ms`. Any subset is allowed, and the parts are summed.
   - `"1h30m"` gives `timedelta(hours=1, minutes=30)`.
   - `"1d12h"` gives `timedelta(days=1, hours=12)`.
   - `"1m30s500ms"` gives `timedelta(minutes=1, seconds=30, milliseconds=500)`.
   - `"1w2d3h4m5s6ms"` is valid.
   - `"1h30M"` is valid because case is mixed freely.
6. Each number may have a fractional part written as digits, a dot, then digits.
   - `"1.5h"` gives `timedelta(minutes=90)`.
   - `"0.5s"` gives `timedelta(milliseconds=500)`.
   - `"2.5d"` gives `timedelta(days=2, hours=12)`.
   - `"1.5h30m"` is valid and gives 2 hours.
   - A number may have more than one digit, as in `"120m"` and `"100ms"`.
7. A bare number with no unit means seconds. `"30"` gives `timedelta(seconds=30)`, and `"1.5"` gives `timedelta(seconds=1.5)`. A bare number is accepted only when it is the whole input. `"1h30"` is invalid.
8. Zero is valid: `"0"`, `"0s"` and `"0h"` give `timedelta(0)`.
9. When a `timedelta` is passed as the value, for example from a `default=`, it is returned unchanged. It is the same object and is not re-parsed. It is still checked against `min` and `max` (criterion 16 applies the same way as for parsed input).

Invalid input. In every case below, `convert` raises `click.BadParameter`. Through a command this is a usage error with exit code 2. The message includes the rejected input as `repr`, for example `'abc'`, and the command's stderr output contains `Invalid value for '--timeout'`:

10. An empty string `""` is rejected.
11. An unknown unit is rejected: `"5x"`, `"5sec"`, `"5y"`, `"5 "`.
12. A repeated unit is rejected: `"1h2h"`, `"30s30s"`.
13. Units out of order are rejected: `"30m1h"`, `"1s1m"`, `"5ms1s"`.
14. A negative value is rejected. This covers `"-5s"`, `"-1"`, `"1h-30m"`, and a leading `+` sign such as `"+5s"`.
15. Malformed numbers or structure are rejected:
    - `"abc"`.
    - `"s"` or `"h30"` (a unit with no number).
    - `"1..5s"` or `"1.s"` (bad numbers).
    - `".5s"` (a number must start with a digit).
    - `"1 h"` or `" 1h"` (whitespace anywhere).
    - `"1h 30m"`.
    - `"1,5h"`.
    - `"1e3s"`.
    - A trailing bare number after a unit, such as `"1h30"`.

Bounds:
16. `min` and `max` are optional `timedelta` values, and both are inclusive. A value equal to a bound is accepted.
17. A value below `min` or above `max` raises `BadParameter`. The message has the form `{value} is not in the range {range}.`
    - `{value}` is `str()` of the parsed `timedelta`.
    - `{range}` is built from the bounds the same way `IntRange` does it, using `str()` of each bound.
    - With both bounds it is `{min}<=x<={max}`. With only `min` it is `x>={min}`. With only `max` it is `x<={max}`.
    - Example: `Duration(min=timedelta(seconds=1), max=timedelta(hours=1))` given `"2h"` fails with `2:00:00 is not in the range 0:00:01<=x<=1:00:00.`
    - Example: `Duration(min=timedelta(seconds=1))` given `"0s"` fails with `0:00:00 is not in the range x>=0:00:01.`
18. With no bounds, any non-negative duration is accepted.
19. Bounds are checked after parsing, so a parse error is reported as a parse error, not a range error.

Metadata:
20. `get_metavar` returns `DURATION`, so help shows `--timeout DURATION`.
21. `to_info_dict()` contains the usual `param_type` and `name` keys, plus `min` and `max`. Each holds the `timedelta` given to the constructor, or `None` if not given. The `name` value is `duration`.
22. `repr(click.Duration())` is `Duration`.
23. `click.Duration()` constructed with no arguments is valid.

Integration:
24. `click.Duration` is importable from the top-level package.
25. It works as `type=` on options and arguments. A `default` string such as `default="30s"` is converted. A `default` `timedelta` is passed through unchanged. With `multiple=True`, each value is converted separately.
26. No existing type changes behaviour.

## Public interface
- Class: `click.Duration`, defined in `src/click/types.py` as a `ParamType[timedelta]` subclass. It is exported from `src/click/__init__.py` with `from .types import Duration as Duration`.
- Constructor: `Duration(min: timedelta | None = None, max: timedelta | None = None)`.
- Attributes: `name = "duration"`, `min`, `max`.
- Methods:
  - `convert(value, param, ctx) -> timedelta`.
  - `get_metavar(param, ctx) -> str`, which returns `"DURATION"`.
  - `to_info_dict()`, which returns the base keys plus `min` and `max`.
  - `__repr__`, which returns `"Duration"`.
- Errors: `click.BadParameter`, raised through the standard `fail` mechanism.

## Examples

```python
import click
from click.testing import CliRunner

@click.command()
@click.option("--timeout", type=click.Duration(), default="30s")
def cli(timeout):
    click.echo(repr(timeout))
```

```
runner.invoke(cli, ["--timeout", "1h30m"])  -> exit 0, "datetime.timedelta(seconds=5400)\n"
runner.invoke(cli, ["--timeout", "1.5h"])   -> exit 0, "datetime.timedelta(seconds=5400)\n"
runner.invoke(cli, ["--timeout", "90"])     -> exit 0, "datetime.timedelta(seconds=90)\n"
runner.invoke(cli, ["--timeout", "2D"])     -> exit 0, "datetime.timedelta(days=2)\n"
runner.invoke(cli, [])                      -> exit 0, "datetime.timedelta(seconds=30)\n"
runner.invoke(cli, ["--timeout", "30m1h"])  -> exit 2, output contains
                                               "Invalid value for '--timeout'" and "'30m1h'"
runner.invoke(cli, ["--timeout", "-5s"])    -> exit 2, output contains "'-5s'"
```

With bounds:

```python
from datetime import timedelta

@click.command()
@click.option(
    "--every",
    type=click.Duration(min=timedelta(seconds=1), max=timedelta(hours=1)),
)
def poll(every):
    click.echo(str(every))
```

```
["--every", "90s"] -> exit 0, "0:01:30\n"
["--every", "1s"]  -> exit 0, "0:00:01\n"   (bound is inclusive)
["--every", "2h"]  -> exit 2, output contains "2:00:00 is not in the range 0:00:01<=x<=1:00:00."
["--every", "0s"]  -> exit 2, output contains "0:00:00 is not in the range 0:00:01<=x<=1:00:00."
["--help"]         -> usage line shows "--every DURATION"
```

Direct use:

```python
click.Duration().convert("1h30m", None, None) == timedelta(minutes=90)
click.Duration().to_info_dict()
# {"param_type": "Duration", "name": "duration", "min": None, "max": None}
```

## Out of scope
- Months, years and other units, and unit aliases such as `sec`, `min`, `hours`.
- Whitespace between parts, ISO 8601 durations (`PT1H`), clock formats (`01:30:00`), and negative durations.
- Clamping values to the bounds.
- Open (exclusive) bounds.
- Shell completion for durations.
- Formatting a `timedelta` back into a human string.
- Changes to the behaviour of any existing type.
