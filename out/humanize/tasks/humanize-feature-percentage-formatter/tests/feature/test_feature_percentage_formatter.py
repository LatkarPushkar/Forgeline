"""Tests for humanize.percentage."""

from __future__ import annotations

import pytest

import humanize


@pytest.mark.parametrize(
    ("value", "kwargs", "expected"),
    [
        (0.256, {}, "25.6%"),
        (0.25, {}, "25.0%"),
        (0.25, {"precision": 0}, "25%"),
        (0.5, {"precision": 0}, "50%"),
        (0.12345, {"precision": 2}, "12.35%"),
        (1, {}, "100.0%"),
        (1.5, {}, "150.0%"),
        (0, {}, "0.0%"),
    ],
)
def test_ac1_ac2_ac3_basic_formatting(value, kwargs, expected) -> None:
    assert humanize.percentage(value, **kwargs) == expected


def test_ac4_no_grouping() -> None:
    assert humanize.percentage(12.345, precision=0) == "1235%"
    assert humanize.percentage(1000) == "100000.0%"


@pytest.mark.parametrize(
    ("value", "precision", "expected"),
    [
        (0.001, 0, "<1%"),
        (0.004, 0, "<1%"),
        (0.0004, 1, "<0.1%"),
        (0.00001, 2, "<0.01%"),
        (0.000004, 3, "<0.001%"),
    ],
)
def test_ac5_small_value_floor(value, precision, expected) -> None:
    assert humanize.percentage(value, precision=precision) == expected


def test_ac6_at_or_above_half_step_rounds() -> None:
    assert humanize.percentage(0.006, precision=0) == "1%"
    assert humanize.percentage(0.0006) == "0.1%"


def test_ac7_negative_floor_flips_token() -> None:
    assert humanize.percentage(-0.001, precision=0) == ">-1%"
    assert humanize.percentage(-0.0004) == ">-0.1%"


def test_ac8_custom_floor_token_both_signs() -> None:
    assert humanize.percentage(0.001, precision=0, floor_token="under ") == "under 1%"
    assert (
        humanize.percentage(-0.001, precision=0, floor_token="under ") == "under -1%"
    )


def test_ac9_negative_normal() -> None:
    assert humanize.percentage(-0.256) == "-25.6%"


def test_ac10_zero_never_floored_or_negative() -> None:
    assert humanize.percentage(0) == "0.0%"
    assert humanize.percentage(0.0) == "0.0%"
    assert humanize.percentage(-0.0) == "0.0%"
    assert humanize.percentage(0, precision=0) == "0%"


def test_ac11_none() -> None:
    assert humanize.percentage(None) is None


def test_ac12_strings() -> None:
    assert humanize.percentage("0.256") == "25.6%"
    assert humanize.percentage("0.001", precision=0) == "<1%"
    assert humanize.percentage("abc") == "abc"


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (float("nan"), "NaN"),
        (float("inf"), "+Inf"),
        (float("-inf"), "-Inf"),
        ("nan", "NaN"),
        ("inf", "+Inf"),
        ("-inf", "-Inf"),
    ],
)
def test_ac13_not_finite(value, expected) -> None:
    assert humanize.percentage(value) == expected


def test_ac14_locale_decimal_separator(monkeypatch) -> None:
    assert humanize.percentage(0.256) == "25.6%"
    monkeypatch.setattr(humanize.number, "decimal_separator", lambda: ",")
    assert humanize.percentage(0.256) == "25,6%"
    assert humanize.percentage(0.0004) == "<0,1%"
    assert humanize.percentage(0.25, precision=0) == "25%"


def test_ac15_precision_validation() -> None:
    with pytest.raises(ValueError, match="precision"):
        humanize.percentage(0.5, precision=-1)
    for bad in (True, False, 1.0, "1"):
        with pytest.raises(TypeError):
            humanize.percentage(0.5, precision=bad)  # type: ignore[arg-type]
    assert humanize.percentage(0.5, precision=0) == "50%"


@pytest.mark.parametrize(
    "value", [None, "abc", float("nan"), float("inf"), 0.5]
)
def test_ac16_precision_checked_first(value) -> None:
    with pytest.raises(ValueError, match="precision"):
        humanize.percentage(value, precision=-1)
    with pytest.raises(TypeError):
        humanize.percentage(value, precision=1.5)  # type: ignore[arg-type]


def test_ac17_exported() -> None:
    assert humanize.percentage is humanize.number.percentage
    names = humanize.__all__
    assert names.index("ordinal") + 1 == names.index("percentage")
    assert names.index("percentage") + 1 == names.index("precisedelta")


def test_ac18_docstring() -> None:
    doc = humanize.percentage.__doc__ or ""
    for section in ("Examples:", "Args:", "Returns:"):
        assert section in doc


def test_ac19_clamp_unchanged() -> None:
    assert humanize.clamp(0, format="{:.0%}", floor=0.01) == "<1%"
    assert humanize.clamp(0.0001, floor=0.01) == "<0.01"
