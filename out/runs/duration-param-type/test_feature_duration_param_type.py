from datetime import timedelta

import pytest
from click.testing import CliRunner

import click


def conv(value, **kw):
    return click.Duration(**kw).convert(value, None, None)


# 1, 3, 4: single units
@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("90s", timedelta(seconds=90)),
        ("2d", timedelta(days=2)),
        ("1w", timedelta(weeks=1)),
        ("15m", timedelta(minutes=15)),
        ("250ms", timedelta(milliseconds=250)),
        ("1m", timedelta(minutes=1)),
        ("1ms", timedelta(milliseconds=1)),
        ("120m", timedelta(minutes=120)),
        ("100ms", timedelta(milliseconds=100)),
    ],
)
def test_single_units(text, expected):
    rv = conv(text)
    assert isinstance(rv, timedelta)
    assert rv == expected


# 2: case-insensitive
@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("1H", timedelta(hours=1)),
        ("90S", timedelta(seconds=90)),
        ("500MS", timedelta(milliseconds=500)),
        ("2D", timedelta(days=2)),
        ("1W", timedelta(days=7)),
    ],
)
def test_case_insensitive(text, expected):
    assert conv(text) == expected


# 5: combined
@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("1h30m", timedelta(hours=1, minutes=30)),
        ("1d12h", timedelta(days=1, hours=12)),
        ("1m30s500ms", timedelta(minutes=1, seconds=30, milliseconds=500)),
        (
            "1w2d3h4m5s6ms",
            timedelta(weeks=1, days=2, hours=3, minutes=4, seconds=5, milliseconds=6),
        ),
        ("1h30M", timedelta(hours=1, minutes=30)),
        ("1w5ms", timedelta(weeks=1, milliseconds=5)),
    ],
)
def test_combined_units(text, expected):
    assert conv(text) == expected


# 6: fractions
@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("1.5h", timedelta(minutes=90)),
        ("0.5s", timedelta(milliseconds=500)),
        ("2.5d", timedelta(days=2, hours=12)),
        ("1.5h30m", timedelta(hours=2)),
    ],
)
def test_fractions(text, expected):
    assert conv(text) == expected


# 7: bare numbers
def test_bare_number_is_seconds():
    assert conv("30") == timedelta(seconds=30)
    assert conv("1.5") == timedelta(seconds=1.5)


# 8: zero
@pytest.mark.parametrize("text", ["0", "0s", "0h"])
def test_zero(text):
    assert conv(text) == timedelta(0)


# 9: timedelta passthrough
def test_timedelta_passthrough_same_object():
    td = timedelta(minutes=3)
    assert conv(td) is td


def test_timedelta_passthrough_checked_against_bounds():
    with pytest.raises(click.BadParameter):
        conv(timedelta(hours=2), max=timedelta(hours=1))
    with pytest.raises(click.BadParameter):
        conv(timedelta(0), min=timedelta(seconds=1))
    td = timedelta(seconds=5)
    assert conv(td, min=td, max=td) is td


# 10-15: invalid
@pytest.mark.parametrize(
    "text",
    [
        "",
        "5x",
        "5sec",
        "5y",
        "5 ",
        "1h2h",
        "30s30s",
        "30m1h",
        "1s1m",
        "5ms1s",
        "-5s",
        "-1",
        "1h-30m",
        "+5s",
        "abc",
        "s",
        "h30",
        "1..5s",
        "1.s",
        ".5s",
        "1 h",
        " 1h",
        "1h 30m",
        "1,5h",
        "1e3s",
        "1h30",
    ],
)
def test_invalid_input_raises_bad_parameter(text):
    with pytest.raises(click.BadParameter) as exc_info:
        conv(text)
    assert repr(text) in exc_info.value.message


def test_invalid_input_cli_usage_error():
    @click.command()
    @click.option("--timeout", type=click.Duration())
    def cli(timeout):
        click.echo(repr(timeout))

    result = CliRunner().invoke(cli, ["--timeout", "30m1h"])
    assert result.exit_code == 2
    assert "Invalid value for '--timeout'" in result.output
    assert "'30m1h'" in result.output

    result = CliRunner().invoke(cli, ["--timeout", "-5s"])
    assert result.exit_code == 2
    assert "'-5s'" in result.output


# 16-19: bounds
def test_bounds_inclusive():
    d = click.Duration(min=timedelta(seconds=1), max=timedelta(hours=1))
    assert d.convert("1s", None, None) == timedelta(seconds=1)
    assert d.convert("1h", None, None) == timedelta(hours=1)


def test_bounds_both_message():
    d = click.Duration(min=timedelta(seconds=1), max=timedelta(hours=1))
    with pytest.raises(click.BadParameter) as exc_info:
        d.convert("2h", None, None)
    assert exc_info.value.message == "2:00:00 is not in the range 0:00:01<=x<=1:00:00."
    with pytest.raises(click.BadParameter) as exc_info:
        d.convert("0s", None, None)
    assert exc_info.value.message == "0:00:00 is not in the range 0:00:01<=x<=1:00:00."


def test_bounds_min_only_message():
    d = click.Duration(min=timedelta(seconds=1))
    with pytest.raises(click.BadParameter) as exc_info:
        d.convert("0s", None, None)
    assert exc_info.value.message == "0:00:00 is not in the range x>=0:00:01."


def test_bounds_max_only_message():
    d = click.Duration(max=timedelta(hours=1))
    with pytest.raises(click.BadParameter) as exc_info:
        d.convert("2h", None, None)
    assert exc_info.value.message == "2:00:00 is not in the range x<=1:00:00."


def test_no_bounds_accepts_any_nonnegative():
    assert conv("52w") == timedelta(weeks=52)


def test_parse_error_not_range_error():
    d = click.Duration(min=timedelta(seconds=1))
    with pytest.raises(click.BadParameter) as exc_info:
        d.convert("abc", None, None)
    assert "range" not in exc_info.value.message
    assert "'abc'" in exc_info.value.message


# 20-23: metadata
def test_metavar_and_help():
    assert click.Duration().get_metavar(None, None) == "DURATION"

    @click.command()
    @click.option(
        "--every",
        type=click.Duration(min=timedelta(seconds=1), max=timedelta(hours=1)),
    )
    def poll(every):
        pass

    result = CliRunner().invoke(poll, ["--help"])
    assert "--every DURATION" in result.output


def test_to_info_dict():
    assert click.Duration().to_info_dict() == {
        "param_type": "Duration",
        "name": "duration",
        "min": None,
        "max": None,
    }
    lo, hi = timedelta(seconds=1), timedelta(hours=1)
    info = click.Duration(min=lo, max=hi).to_info_dict()
    assert info["min"] == lo
    assert info["max"] == hi


def test_repr():
    assert repr(click.Duration()) == "Duration"


# 24-25: integration
def test_cli_examples():
    @click.command()
    @click.option("--timeout", type=click.Duration(), default="30s")
    def cli(timeout):
        click.echo(repr(timeout))

    runner = CliRunner()
    cases = [
        (["--timeout", "1h30m"], "datetime.timedelta(seconds=5400)\n"),
        (["--timeout", "1.5h"], "datetime.timedelta(seconds=5400)\n"),
        (["--timeout", "90"], "datetime.timedelta(seconds=90)\n"),
        (["--timeout", "2D"], "datetime.timedelta(days=2)\n"),
        ([], "datetime.timedelta(seconds=30)\n"),
    ]
    for args, out in cases:
        result = runner.invoke(cli, args)
        assert result.exit_code == 0
        assert result.output == out


def test_cli_bounds():
    @click.command()
    @click.option(
        "--every",
        type=click.Duration(min=timedelta(seconds=1), max=timedelta(hours=1)),
    )
    def poll(every):
        click.echo(str(every))

    runner = CliRunner()
    result = runner.invoke(poll, ["--every", "90s"])
    assert (result.exit_code, result.output) == (0, "0:01:30\n")
    result = runner.invoke(poll, ["--every", "1s"])
    assert (result.exit_code, result.output) == (0, "0:00:01\n")
    result = runner.invoke(poll, ["--every", "2h"])
    assert result.exit_code == 2
    assert "2:00:00 is not in the range 0:00:01<=x<=1:00:00." in result.output


def test_default_timedelta_passthrough():
    default = timedelta(minutes=7)
    seen = []

    @click.command()
    @click.option("--t", type=click.Duration(), default=default)
    def cli(t):
        seen.append(t)

    assert CliRunner().invoke(cli, []).exit_code == 0
    assert seen[0] is default


def test_argument_and_multiple():
    @click.command()
    @click.argument("a", type=click.Duration())
    @click.option("--t", type=click.Duration(), multiple=True)
    def cli(a, t):
        click.echo(repr((a, t)))

    result = CliRunner().invoke(cli, ["--t", "1m", "--t", "2s", "1h"])
    assert result.exit_code == 0
    assert result.output == (
        "(datetime.timedelta(seconds=3600), "
        "(datetime.timedelta(seconds=60), datetime.timedelta(seconds=2)))\n"
    )
