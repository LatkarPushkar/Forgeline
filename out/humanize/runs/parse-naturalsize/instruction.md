# parse_size: turn a human-readable file size back into a byte count

## Background
`humanize.naturalsize` turns a byte count into text such as `"1.5 MB"`, `"2.9 KiB"` or `"300B"`. The library has no function that does the reverse. Config files, CLI flags and user input often give limits as `"500 MB"` or `"2GiB"`, and callers must write their own parser. This feature adds `humanize.parse_size`. It reads any size text that `naturalsize` can produce, plus a few common spellings, and returns an exact integer byte count.

## User story
As a developer using humanize, I want to convert a string like `"1.5 MB"` or `"2GiB"` into a number of bytes, so that I can read size limits from config files or user input with the same unit conventions that `naturalsize` writes.

## Acceptance criteria

### Input grammar
1. The input is accepted as: optional surrounding whitespace, an optional sign (`+` or `-`), a number, optional whitespace, then an optional unit. Whitespace between number and unit may be absent, a single space, or several spaces or tabs: `"1.5MB"`, `"1.5 MB"` and `"1.5   MB"` all give `1500000`.
   - Whitespace means ASCII whitespace only: space, tab, newline, carriage return, form feed and vertical tab. Other Unicode space characters, such as the no-break space `"\u00a0"`, are not whitespace for this function. Where one appears in the input, in any position, `ValueError` is raised.
2. The number is one or more ASCII digits (`0` to `9`) with an optional `.` fractional part. These forms are valid: `"1"`, `"1.5"`, `".5"`, `"1."`. So `parse_size("1.")` is `1`, `parse_size(".5 KB")` is `500`, and `parse_size("0.5 B")` is `1`.
3. Each of these raises `ValueError`: thousands separators (`"1,000 B"`), underscores (`"1_000"`), exponent notation (`"1e3"`, `"1E3 B"`), `"nan"`, `"inf"`, `"infinity"`, a bare `"."`, a malformed number (`"1..5 MB"`, `"1.2.3"`), and a sign with no number (`"-"`, `"+ MB"`).
   - Digits must be ASCII `0` to `9` only. Non-ASCII digits raise `ValueError`, whether in the integer part or the fractional part. This includes Arabic-Indic digits such as `"\u0663"` (`"\u0663 MB"`) and fullwidth digits such as `"\uff11"` (`"\uff11 MB"`, `"1.\uff15 MB"`).
4. A sign must come directly before the number. Surrounding whitespace is allowed before the sign. Two signs, as in `"--5"` or `"+-5"`, raise `ValueError`.
5. Unit matching ignores case and ignores leading or trailing whitespace around the unit, using the ASCII whitespace defined in criterion 1. `"1 mb"`, `"1 Mb"`, `"1 MB"` and `"1 mB"` all give `1000000`.

### Byte units
6. With no unit, or with the unit `b`, `byte` or `bytes` in any case, the multiplier is 1. So `"512"`, `"512 bytes"`, `"1 Byte"`, `"300B"` and `"300b"` give `512`, `512`, `1`, `300` and `300`.

### Decimal units (base 1000)
7. A two-letter unit ending in `B` with no `i` is decimal, in any case. `kB`, `KB` and `kb` all give 10**3. The other multipliers are:

   | Unit | Multiplier |
   |---|---|
   | MB | 10**6 |
   | GB | 10**9 |
   | TB | 10**12 |
   | PB | 10**15 |
   | EB | 10**18 |
   | ZB | 10**21 |
   | YB | 10**24 |
   | RB | 10**27 |
   | QB | 10**30 |

   For example, `"1 kB"` is `1000` and `"3.0 MB"` is `3000000`.

### Binary units (base 1024)
8. `KiB` is 2**10, `MiB` is 2**20, `GiB` is 2**30, `TiB` is 2**40, `PiB` is 2**50, `EiB` is 2**60, `ZiB` is 2**70, `YiB` is 2**80, `RiB` is 2**90 and `QiB` is 2**100. Matching ignores case, so `"1 kib"` is `1024` and `"2 GiB"` is `2147483648`.

### GNU units (base 1024)
9. A single prefix letter with no `B`, any of `K M G T P E Z Y R Q` in either case, means base 1024. `K` is 2**10, `M` is 2**20, and so on up to `Q` at 2**100. `"2K"` is `2048`, `"2 k"` is `2048`, and `"1M"` is `1048576`. `"2.9K"`, which is what `naturalsize(3000, gnu=True)` writes, gives `2970`, the nearest byte to 2.9 * 1024 = 2969.6.
10. The decimal/binary/GNU split is by spelling only. `"1 K"` (base 1024) and `"1 KB"` (base 1000) are different values. `"300B"` is bytes, not a GNU unit.

### Exactness and rounding
11. Arithmetic is exact, with no float error. The result is the number times the multiplier, rounded to the nearest whole byte, with halves rounded away from zero.
    - `"1.5 MB"` → `1500000`
    - `"1.5 KiB"` → `1536`
    - `"0.5 B"` → `1`
    - `"0.4 B"` → `0`
    - `"1.0 QB"` → `10**30`
    - `"0.1 KB"` → `100`
    - `"2.5 B"` → `3`
    - `"0.0005 KB"` → `1` (0.5 byte rounds up)
    - A very long fraction such as `"0.1234567890123456789012345 QB"` is computed exactly, not through a float.
12. The return type is always `int`, including values above 2**63 and values of 0 (`"0"`, `"0 MB"`, `"0.0 GiB"` give `0`).

### Signs
13. A leading `-` gives a negative result. `"-4.0 KiB"` is `-4096`, `"-1.5 MB"` is `-1500000`, and `"-0.5 B"` is `-1`, because halves round away from zero. `"-0.4 B"` and `"-0"` give `0`. A leading `+` is ignored: `"+2 MB"` is `2000000`.

### Round trip
14. For integer byte counts that `naturalsize` formats without rounding loss, `parse_size(naturalsize(n, ...)) == n` in decimal, binary (`binary=True`) and GNU (`gnu=True`) modes. Checked cases:
    - Decimal: `1` (`"1 Byte"`), `300`, `3000000`, `10**28` (`"10.0 RB"`)
    - Binary: `4096` (`"4.0 KiB"`), `-4096`
    - GNU: `300` (`"300B"`), `2048` (`"2.0K"`)
    - Zero: `0` (`"0 Bytes"`)
    - Both `"1 Byte"` and `"5 Bytes"` are accepted.

### Errors
15. A non-`str` argument raises `TypeError`. This covers `None`, `int`, `float`, `bytes` and `list`. A `str` subclass is accepted. The message names the received type using `type(value).__name__`. For example, the message contains `NoneType` for `None`, `int` for `1024`, `float` for `1.5`, `bytes` for `b"1 MB"` and `list` for `["1 MB"]`.
16. An empty string or a whitespace-only string raises `ValueError`.
17. These inputs raise `ValueError`:
    - No number: `"MB"`, `"KiB"`.
    - Unknown unit: `"5 parsecs"`, `"5 KIBB"`, `"5 MiBB"`, `"5 iB"`, `"5 Bits"`, `"5 kbit"`, `"5 BB"`, `"5 Mi"`.
    - Mixed-up units: `"5 KiK"`, `"5 Ki"`.
    - Several numbers: `"1 2 MB"`.
    - Trailing garbage: `"5 MB extra"`.
    - Split unit: `"5 M B"`.
    - Malformed number: see criterion 3.

    The unit is a single run of letters with no internal whitespace, and it must exactly match one of the units listed in criteria 6 to 9 (ignoring case). Anything else after the number is an unknown unit and raises `ValueError`. This is why `"5 M B"` (the unit would have to be `M B`, which has internal whitespace), `"5 BB"` and `"5 Mi"` (neither is a listed unit) are all rejected.
18. The `ValueError` message includes `repr(value)`. For example, `parse_size("5 parsecs")` raises with the message `Could not parse file size: '5 parsecs'`. The same format applies to every `ValueError` above, including the empty-string case, which uses `''`.
19. A failed call has no side effects.

### Locale independence
20. Parsing is English-only and does not depend on the active locale. Translated unit names and locale decimal separators are not understood. For example, with a locale active that uses a comma decimal separator, `"1,5 MB"` still raises `ValueError`. Calling `humanize.activate(...)` or `humanize.deactivate()` does not change any result of `parse_size`. Parsing does not call the translation machinery.

### Existing behaviour
21. `naturalsize` and every other existing function keep their current behaviour. No new dependencies are added, and the `suffixes` table is unchanged. The change adds `parse_size` and nothing else observable: no other name in the `humanize` or `humanize.filesize` namespaces is added or changed apart from `parse_size` itself. In particular, helper or loop variables used while building any internal lookup table do not remain as module-level names. The change keeps the original line endings of every file it touches, so the diff shows only the lines that were added or changed.

## Public interface
- Name and signature: `parse_size(value: str) -> int`. It takes one positional parameter, `value`, a `str`, with no default.
- Defined in `src/humanize/filesize.py`, next to `naturalsize`.
- Imported in `src/humanize/__init__.py` as `from humanize.filesize import ...`, next to `naturalsize`. It is available as `humanize.parse_size` and `humanize.filesize.parse_size`. `"parse_size"` is added to `__all__` in alphabetical order (after `"ordinal"`, before `"precisedelta"`, or wherever alphabetical order places it among the existing entries).
- Returns an `int`. Raises `TypeError` for non-`str` input and `ValueError` for unparsable text (see Errors).
- It has a Google-style docstring (`Examples:` with a `pycon` fenced block, `Args:`, `Returns:` and `Raises:`) containing runnable doctests in the same style as `naturalsize`. The doctests pass under the project's doctest run.

## Examples
```pycon
>>> import humanize
>>> humanize.parse_size("1.5 MB")
1500000
>>> humanize.parse_size("2 GiB")
2147483648
>>> humanize.parse_size("512 bytes")
512
>>> humanize.parse_size("1 Byte")
1
>>> humanize.parse_size("300B")
300
>>> humanize.parse_size("2K")
2048
>>> humanize.parse_size("2.9K")
2970
>>> humanize.parse_size("  1.5 kb ")
1500
>>> humanize.parse_size("1.5 KiB")
1536
>>> humanize.parse_size("0.5 B")
1
>>> humanize.parse_size("0.4 B")
0
>>> humanize.parse_size("1.0 QB") == 10**30
True
>>> humanize.parse_size("-4.0 KiB")
-4096
>>> humanize.parse_size("+2 MB")
2000000
>>> humanize.parse_size(humanize.naturalsize(10**28))
10000000000000000000000000000
>>> humanize.parse_size(humanize.naturalsize(4096, binary=True)) == 4096
True
>>> humanize.parse_size(humanize.naturalsize(300, gnu=True))
300
>>> humanize.parse_size("5 parsecs")
Traceback (most recent call last):
    ...
ValueError: Could not parse file size: '5 parsecs'
>>> humanize.parse_size("1,000 B")
Traceback (most recent call last):
    ...
ValueError: Could not parse file size: '1,000 B'
>>> humanize.parse_size(1024)
Traceback (most recent call last):
    ...
TypeError: ...
```

## Out of scope
- Bit units (`"5 Mb"` as megabits, `kbit`, `Gbps`) and rates (`"MB/s"`).
- Localized unit names, locale decimal separators and thousands separators, including `humanize.activate`-aware parsing.
- Exponent notation, `nan`, `inf` and underscore digit groups.
- A fractional or float return value, an option to choose the rounding mode, and a default or fallback argument.
- Parsing multiple values in one string (`"1 GB 500 MB"`).
- Accepting `int`, `float` or `bytes` input (these raise `TypeError`).
- Changes to `naturalsize`, to the `suffixes` table, to translations (`.po` files), or to documentation beyond the docstring.
