import pytest
from click.testing import CliRunner

import click


def _cli(default, type_=bool):
    @click.command()
    @click.option("--x", type=type_, default=default)
    def cli(x):
        click.echo(repr(x))

    return cli


def test_crit1_int_one_converts_to_true():
    assert click.BOOL.convert(1, None, None) is True


def test_crit2_int_zero_converts_to_false():
    assert click.BOOL.convert(0, None, None) is False


def test_crit3_real_bools_unchanged():
    assert click.BOOL.convert(True, None, None) is True
    assert click.BOOL.convert(False, None, None) is False


@pytest.mark.parametrize("type_", [bool, click.BOOL])
@pytest.mark.parametrize(("default", "out"), [(1, "True\n"), (0, "False\n")])
def test_crit4_int_default(type_, default, out):
    r = CliRunner().invoke(_cli(default, type_), [])
    assert r.exit_code == 0
    assert r.output == out


@pytest.mark.parametrize(
    "value", [2, -1, 1.5, 0.0, object(), [1], None, 1.0]
)
def test_crit5_other_non_str_raises_bad_parameter(value):
    with pytest.raises(click.BadParameter):
        click.BOOL.convert(value, None, None)


def test_crit6_message_text():
    with pytest.raises(click.BadParameter) as ei:
        click.BOOL.convert(2, None, None)
    states = ", ".join(sorted(click.types.BoolParamType.bool_states))
    assert ei.value.message == (
        f"2 is not a valid boolean. Recognized values: {states}"
    )


def test_crit7_bad_default_is_usage_error():
    r = CliRunner().invoke(_cli(2), [])
    assert r.exit_code == 2
    assert "Error: Invalid value for '--x': 2 is not a valid boolean." in r.output
    assert isinstance(r.exception, SystemExit)
    assert r.exception.code == 2


def test_crit8_str_to_bool_non_str():
    f = click.types.BoolParamType.str_to_bool
    assert f(2) is None
    assert f(1.5) is None
    assert f(object()) is None
    assert f(1) is True
    assert f(0) is False
    assert f(True) is True
    assert f(False) is False


def test_crit9_string_handling_unchanged():
    f = click.types.BoolParamType.str_to_bool
    assert f(" YES ") is True
    assert f("Off") is False
    assert f("maybe") is None
    for key, val in click.types.BoolParamType.bool_states.items():
        assert click.BOOL.convert(key, None, None) is val
    with pytest.raises(click.BadParameter, match="'maybe' is not a valid boolean"):
        click.BOOL.convert("maybe", None, None)


@pytest.mark.parametrize(
    ("args", "out"),
    [(["--x", "1"], "True\n"), (["--x", "0"], "False\n"),
     (["--x", "true"], "True\n"), (["--x", "no"], "False\n")],
)
def test_crit10_command_line_values(args, out):
    r = CliRunner().invoke(_cli(1), args)
    assert r.exit_code == 0
    assert r.output == out


def test_crit10_command_line_banana_and_default_override():
    r = CliRunner().invoke(_cli(1), ["--x", "banana"])
    assert r.exit_code == 2
    assert "'banana' is not a valid boolean" in r.output


def test_crit10_envvar_unchanged():
    @click.command()
    @click.option("--x", type=bool, default=1, envvar="BUGFIX_X")
    def cli(x):
        click.echo(repr(x))

    r = CliRunner().invoke(cli, [], env={"BUGFIX_X": "no"})
    assert r.output == "False\n"


@pytest.mark.parametrize("default", [True, False])
def test_crit11_flag_defaults(default):
    @click.command()
    @click.option("--flag/--no-flag", default=default)
    def cli(flag):
        click.echo(repr(flag))

    r = CliRunner().invoke(cli, [])
    assert r.output == f"{default}\n"
