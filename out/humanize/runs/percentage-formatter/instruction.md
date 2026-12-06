# percentage: format a ratio as a friendly percentage

## Background
`humanize` has no helper for showing a ratio such as 0.256 as "25.6%". Users currently build one from `clamp` with a format string like `"{:.0%}"`, and they have to work out and pass the floor themselves. That recipe has two further problems. It shows exact zero as "<1%", and it ignores the active locale's decimal separator. A small non-zero share is also easy to render as "0%", which misleads readers on progress bars, coverage reports, dashboards and A/B results. A dedicated function should tie the "too small to show" floor to the chosen precision and leave exact zero alone.

## User story
As a developer building dashboards or reports, I want to call one function that turns a ratio into a percentage string with a chosen number of decimals, so that small non-zero values never read as zero and the output follows the active locale's decimal separator.

## Acceptance criteria
1. `humanize.percentage(0.256)` returns `'25.6%'`. The default precision is 1 and the default floor token is `"<"`.
2. The value is a ratio, so 1.0 means 100%. The result is the percent value (`value * 100`) formatted in fixed-point notation with exactly `precision` decimal places, then `%` is appended.
   - **Exact decimal arithmetic.** The percent value is computed from the decimal value of the input, not from its binary floating-point representation. For a float, the decimal value is its shortest round-trip decimal representation (what `repr` shows). For an int, it is the exact integer. The multiplication by 100 is done in exact decimal arithmetic. For example, the input `12.345` is treated as exactly 12.345, so its percent value is exactly 1234.5.
   - **Rounding mode.** Rounding to `precision` places is half away from zero (`ROUND_HALF_UP` on the magnitude). An exact tie always rounds to the larger magnitude, for positive and negative values alike. It is not round-half-to-even, and it does not follow the binary float's stored value.
   - Trailing zeros are kept: `percentage(0.25)` returns `'25.0%'`.
   - `percentage(0.25, precision=0)` returns `'25%'`, with no decimal point.
   - `percentage(0.5, precision=0)` returns `'50%'`.
   - `percentage(0.12345, precision=2)` returns `'12.35%'`.
   - `percentage(1)` returns `'100.0%'`.
   - `percentage(1.5)` returns `'150.0%'`.
   - `percentage(0)` returns `'0.0%'`.
3. Values above 100% are formatted normally, with no ceiling and no ">" token. `percentage(1.5)` returns `'150.0%'`.
4. No thousands grouping is applied. `percentage(12.345, precision=0)` returns `'1235%'`, because the percent value is exactly 1234.5 and the tie rounds up. `percentage(1000)` returns `'100000.0%'`.
5. Small-value floor: define `step` as 10**-precision, in percent units. If `value != 0` and `abs(value * 100) < step / 2`, so that it would round to zero at this precision, the result is `floor_token + <step formatted at the same precision> + "%"`.
   - The comparison uses the same exact decimal arithmetic as criterion 2: `abs(value * 100)` is computed from the decimal value of the input and compared with `step / 2` exactly. It is not a binary floating-point comparison, so inputs close to the half-step boundary give the same result as the decimal reading of the input.
   - A percent value exactly equal to half a step is not floored (see criterion 6).
   - `percentage(0.001, precision=0)` returns `'<1%'`.
   - `percentage(0.004, precision=0)` returns `'<1%'`.
   - `percentage(0.0004)` returns `'<0.1%'`.
   - `percentage(0.00001, precision=2)` returns `'<0.01%'`.
   - `percentage(0.000004, precision=3)` returns `'<0.001%'`.
6. Values whose percent value is at or above half a step are not floored and are rounded normally, using the rounding mode in criterion 2. `percentage(0.006, precision=0)` returns `'1%'`. `percentage(0.005, precision=0)` returns `'1%'`, because the percent value is exactly half a step. `percentage(0.0006)` returns `'0.1%'`. `percentage(0.00001, precision=3)` returns `'0.001%'`, because 0.001% is not below half a step (0.0005).
7. Negative tiny values mirror the floor. With the default floor token, the token is flipped to `">"` and the step is negated, so `percentage(-0.001, precision=0)` returns `'>-1%'` and `percentage(-0.0004)` returns `'>-0.1%'`. The same half-step rule and exact decimal comparison as criterion 5 apply to the magnitude.
8. A caller-supplied floor token that differs from the default is used as the prefix for both signs. `percentage(0.001, precision=0, floor_token="under ")` returns `'under 1%'`. `percentage(-0.001, precision=0, floor_token="under ")` returns `'under -1%'`.
   - A caller who passes `floor_token="<"` explicitly gets the same result as the default, because the two cannot be told apart. The negative case is therefore flipped to `">"`: `percentage(-0.001, precision=0, floor_token="<")` returns `'>-1%'`. The positive case is `'<1%'` either way.
9. Ordinary negative values format normally: `percentage(-0.256)` returns `'-25.6%'`. A negative value that rounds to a non-zero displayed amount shows its minus sign. Rounding follows criterion 2, so `percentage(-0.005, precision=0)` returns `'-1%'`.
10. Exactly 0, `0.0` and `-0.0` are never floored and are never shown with a minus sign. `percentage(0)` returns `'0.0%'`, `percentage(-0.0)` returns `'0.0%'`, and `percentage(0, precision=0)` returns `'0%'`.
11. `percentage(None)` returns `None`.
12. A string value is converted as a float, and the percent value then follows criterion 2 using the converted float's decimal value. `percentage("0.256")` returns `'25.6%'`, and `percentage("0.001", precision=0)` returns `'<1%'`. A string that cannot be converted is returned unchanged: `percentage("abc")` returns `'abc'`.
13. NaN and ±infinity return the same strings as the module's other formatters:
    - NaN returns `'NaN'`.
    - `float("inf")` returns `'+Inf'`.
    - `float("-inf")` returns `'-Inf'`.
    - The strings `"nan"`, `"inf"` and `"-inf"` behave the same way, because they convert to those floats.
14. The decimal point in the output is replaced by the active locale's decimal separator. The separator is the one returned by `decimal_separator()` from `humanize.i18n`, which `humanize.number` already uses for `intword` and `intcomma`. The substitution applies to the decimal point of the number, including the one inside a floored result such as `'<0,1%'`. The percent sign and the floor token are not changed.
    - With a locale whose separator is `,` (for example, one for which `decimal_separator()` returns `,`), `percentage(0.256)` returns `'25,6%'` and `percentage(0.0004)` returns `'<0,1%'`.
    - With no locale active, or the default locale, the separator is `.`.
    - With precision 0 there is no decimal point, so the output is unchanged.
15. `precision` must be a non-negative integer.
    - A negative `precision` raises `ValueError`, and the message names the parameter (it contains the word "precision").
    - A `bool` precision (`True` or `False`) raises `TypeError`.
    - A non-int precision such as `1.0` or `"1"` raises `TypeError`.
    - `precision=0` is valid.
16. Precision is validated before the value is examined, so an invalid precision raises even when `value` is `None`, a non-numeric string, NaN or infinity.
17. `humanize.percentage` is importable from the top-level package. `"percentage"` is listed in `humanize.__all__` in alphabetical position, after `"ordinal"` and before `"precisedelta"`.
18. The function has a Google-style docstring (summary, doctest-style Examples, Args, Returns) in the same style as `clamp`. Its doctest examples pass when the project's doctests are run.
19. Existing behaviour is unchanged. `clamp` and every other function behave as before, and `percentage` does not alter `clamp`'s handling of exact zero.

## Public interface
- **Name:** `percentage`
- **Defined in:** `src/humanize/number.py`, module `humanize.number`.
- **Exported as:** `humanize.percentage`, imported in `src/humanize/__init__.py` and added to `__all__`.
- **Signature:** `percentage(value: NumberOrString | None, precision: int = 1, floor_token: str = "<") -> str | None`
  - `value`: a ratio as an int, float, numeric string or `None`. 1.0 means 100%.
  - `precision`: the number of decimal places in the percentage. It must be an int of at least 0 and must not be a `bool`.
  - `floor_token`: the prefix used for a non-zero value too small to show at the chosen precision. The default is `"<"`. A value other than `"<"` is used for both signs. An explicit `"<"` behaves like the default, so negative values get `">"`.
- **Returns:** a string such as `'25.6%'`, `None` when `value` is `None`, or the original string when it cannot be converted to a number.
- **Raises:** `ValueError` for a negative `precision`. `TypeError` for a `bool` or non-int `precision`.

## Examples
```pycon
>>> import humanize
>>> humanize.percentage(0.256)
'25.6%'
>>> humanize.percentage(0.25)
'25.0%'
>>> humanize.percentage(0.5, precision=0)
'50%'
>>> humanize.percentage(0.12345, precision=2)
'12.35%'
>>> humanize.percentage(12.345, precision=0)
'1235%'
>>> humanize.percentage(1.5)
'150.0%'
>>> humanize.percentage(0)
'0.0%'
>>> humanize.percentage(0.001, precision=0)
'<1%'
>>> humanize.percentage(0.0004)
'<0.1%'
>>> humanize.percentage(0.000004, precision=3)
'<0.001%'
>>> humanize.percentage(0.00001, precision=3)
'0.001%'
>>> humanize.percentage(0.006, precision=0)
'1%'
>>> humanize.percentage(-0.001, precision=0)
'>-1%'
>>> humanize.percentage(-0.256)
'-25.6%'
>>> humanize.percentage(0.001, precision=0, floor_token="under ")
'under 1%'
>>> humanize.percentage("0.256")
'25.6%'
>>> humanize.percentage("abc")
'abc'
>>> humanize.percentage(None) is None
True
>>> humanize.percentage(float("nan"))
'NaN'
>>> humanize.percentage(float("inf"))
'+Inf'
>>> humanize.percentage(0.5, precision=-1)
Traceback (most recent call last):
    ...
ValueError: precision must be a non-negative integer
```

With a locale whose decimal separator is `,` activated through `humanize.i18n`, so that `decimal_separator()` returns `,`:
```pycon
>>> humanize.percentage(0.256)
'25,6%'
```

## Out of scope
- Thousands grouping or a configurable separator beyond the active locale's decimal separator.
- A ceiling such as ">99.9%" for values close to 100%, or any clamping of values above 100%.
- Significant-figure or scientific notation, and a percent-point or basis-point mode.
- A configurable ceiling token, or a floor token that differs by sign.
- Telling an explicitly passed `"<"` apart from the default.
- Changes to `clamp`, `intword`, `intcomma` or any other existing function.
- Translation catalogs for new strings. The function adds no translatable text, and `floor_token` is passed through untranslated.
- Locale-specific percent-sign placement or spacing, such as "25 %" in some locales.
