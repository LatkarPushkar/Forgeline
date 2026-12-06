import click
import pytest
from click.testing import CliRunner

BOOL_LIST = "0, 1, f, false, n, no, off, on, t, true, y, yes"


def make(**kw):
    @click.command()
    @click.option("--upper", "mode", flag_value="upper", default="plain", **kw)
    def cli(mode):
        click.echo(mode)

    return cli


def run(cli, env, args=(), **kw):
    return CliRunner().invoke(cli, list(args), env=env, **kw)


def test_exact_match():
    r = run(make(envvar="MYAPP_UPPER"), {"MYAPP_UPPER": "upper"})
    assert r.exit_code == 0
    assert r.output == "upper\n"


@pytest.mark.parametrize("v", ["1", "true", "yes", "on", "t", "y", " TRUE ", "Yes"])
def test_truthy(v):
    r = run(make(envvar="MYAPP_UPPER"), {"MYAPP_UPPER": v})
    assert r.exit_code == 0
    assert r.output == "upper\n"


@pytest.mark.parametrize("v", ["0", "false", "no", "off", "f", "n", "NO"])
def test_falsy(v):
    r = run(make(envvar="MYAPP_UPPER"), {"MYAPP_UPPER": v})
    assert r.exit_code == 0
    assert r.output == "False\n"


def test_empty_is_unset():
    r = run(make(envvar="MYAPP_UPPER"), {"MYAPP_UPPER": ""})
    assert r.exit_code == 0
    assert r.output == "plain\n"


def test_unrecognized_value_errors():
    r = run(make(envvar="MYAPP_UPPER"), {"MYAPP_UPPER": "maybe"})
    assert r.exit_code == 2
    assert "Usage: cli [OPTIONS]" in r.output
    assert "Try 'cli --help' for help." in r.output
    assert "Error: Invalid value for '--upper': " in r.output
    assert (
        "'maybe' is not a valid boolean. Recognized values: "
        + BOOL_LIST
        + ". The flag value 'upper' is also accepted."
    ) in r.output


def test_whitespace_only_errors():
    r = run(make(envvar="MYAPP_UPPER"), {"MYAPP_UPPER": "   "})
    assert r.exit_code == 2
    assert "'   ' is not a valid boolean. Recognized values: " + BOOL_LIST in r.output


def test_case_sensitive_flag_value():
    r = run(make(envvar="MYAPP_UPPER"), {"MYAPP_UPPER": "UPPER"})
    assert r.exit_code == 2


def test_show_envvar_hint():
    r = run(make(envvar="MYAPP_UPPER", show_envvar=True), {"MYAPP_UPPER": "maybe"})
    assert r.exit_code == 2
    assert "'--upper' (env var: 'MYAPP_UPPER')" in r.output


def test_show_envvar_multiple_names():
    r = run(
        make(envvar=["A_UP", "B_UP"], show_envvar=True), {"B_UP": "maybe"}
    )
    assert r.exit_code == 2
    assert "(env var: 'A_UP', 'B_UP')" in r.output


def test_no_show_envvar_hides_name():
    r = run(make(envvar="MYAPP_UPPER"), {"MYAPP_UPPER": "maybe"})
    assert r.exit_code == 2
    assert "MYAPP_UPPER" not in r.output


def test_auto_envvar_prefix():
    cli = make()
    r = run(cli, {"MYAPP_MODE": "maybe"}, auto_envvar_prefix="MYAPP")
    assert r.exit_code == 2
    assert "Invalid value for '--upper'" in r.output
    assert "MYAPP_MODE" not in r.output
    r = run(cli, {"MYAPP_MODE": "true"}, auto_envvar_prefix="MYAPP")
    assert r.exit_code == 0 and r.output == "upper\n"


def test_first_nonempty_envvar_validated():
    cli = make(envvar=["A_UP", "B_UP"])
    assert run(cli, {"A_UP": "maybe", "B_UP": "upper"}).exit_code == 2
    r = run(cli, {"A_UP": "upper", "B_UP": "maybe"})
    assert r.exit_code == 0 and r.output == "upper\n"


def test_command_line_wins():
    r = run(make(envvar="MYAPP_UPPER"), {"MYAPP_UPPER": "maybe"}, ["--upper"])
    assert r.exit_code == 0
    assert r.output == "upper\n"


def test_command_line_value_still_error():
    r = run(make(envvar="MYAPP_UPPER"), {}, ["--upper=maybe"])
    assert r.exit_code == 2


def test_boolean_flag_unchanged():
    @click.command()
    @click.option("--x", is_flag=True, envvar="MYAPP_X")
    def cli(x):
        click.echo(x)

    r = run(cli, {"MYAPP_X": "maybe"})
    assert r.exit_code == 2
    assert "'maybe' is not a valid boolean. Recognized values:" in r.output


def test_feature_switches_each_validated():
    @click.command()
    @click.option("--a", "m", flag_value="a", envvar="E_A", default="d")
    @click.option("--b", "m", flag_value="b", envvar="E_B")
    def cli(m):
        click.echo(m)

    assert run(cli, {"E_B": "maybe"}).exit_code == 2
    assert run(cli, {"E_A": "maybe"}).exit_code == 2
    r = run(cli, {"E_B": "b"})
    assert r.exit_code == 0 and r.output == "b\n"


def _level():
    @click.command()
    @click.option("--level", "level", flag_value=42, envvar="L", default=0)
    def cli(level):
        click.echo(repr(level))

    return cli


def test_non_string_flag_value():
    r = run(_level(), {"L": "42"})
    assert r.exit_code == 0 and r.output == "42\n"
    r = run(_level(), {"L": "foo"})
    assert r.exit_code == 2
    assert "The flag value 42 is also accepted." in r.output
