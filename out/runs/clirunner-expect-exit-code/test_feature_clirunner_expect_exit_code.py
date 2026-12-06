import re

import click
import pytest
from click.testing import CliRunner


@click.command()
@click.argument("name")
def hello(name):
    click.echo(f"Hello {name}")


@click.command()
def boom():
    click.echo("starting")
    click.echo("err-text", err=True)
    raise ValueError("kaboom")


@click.command()
@click.argument("code")
def leave(code):
    click.echo("out-text")
    click.echo("err-text", err=True)
    raise SystemExit(code)


@click.command()
def ok():
    pass


runner = CliRunner()


def test_ac1_ac2_default_no_check():
    assert runner.invoke(hello, []).exit_code == 2
    r = runner.invoke(hello, [], expected_exit_code=None)
    assert r.exit_code == 2


def test_ac3_match_returns_result():
    r = runner.invoke(hello, ["World"], expected_exit_code=0)
    assert r.output == "Hello World\n"
    assert r.exit_code == 0
    r = runner.invoke(hello, [], expected_exit_code=2)
    assert r.exit_code == 2


def test_ac4_zero_is_real_expectation():
    with pytest.raises(AssertionError):
        runner.invoke(leave, ["1"], expected_exit_code=0)


def test_ac5_ac6_message_content():
    with pytest.raises(AssertionError) as ei:
        runner.invoke(leave, ["3"], expected_exit_code=0)
    msg = str(ei.value)
    assert re.search(r"(?<!\w)0(?!\w)", msg) and re.search(r"(?<!\w)3(?!\w)", msg)
    assert "out-text" in msg
    assert "err-text" in msg


def test_ac6_traceback_included():
    with pytest.raises(AssertionError) as ei:
        runner.invoke(boom, expected_exit_code=0)
    msg = str(ei.value)
    assert "starting" in msg
    assert "err-text" in msg
    assert "ValueError: kaboom" in msg
    assert "Traceback" in msg


def test_ac7_systemexit_no_traceback():
    with pytest.raises(AssertionError) as ei:
        runner.invoke(hello, [], expected_exit_code=0)
    msg = str(ei.value)
    assert "Missing argument 'NAME'" in msg
    assert "Traceback" not in msg
    assert "SystemExit" not in msg


def test_ac8_normal_exit_no_traceback():
    with pytest.raises(AssertionError) as ei:
        runner.invoke(ok, expected_exit_code=1)
    msg = str(ei.value)
    assert "Traceback" not in msg
    assert re.search(r"(?<!\w)1(?!\w)", msg) and re.search(r"(?<!\w)0(?!\w)", msg)


def test_ac9_empty_streams():
    with pytest.raises(AssertionError) as ei:
        runner.invoke(ok, expected_exit_code=5)
    assert re.search(r"(?<!\w)5(?!\w)", str(ei.value))


def test_ac10_exit_code_normalisation():
    runner.invoke(leave, ["text"], expected_exit_code=1)
    with pytest.raises(AssertionError):
        runner.invoke(leave, ["text"], expected_exit_code=0)

    @click.command()
    def none_exit():
        raise SystemExit(None)

    runner.invoke(none_exit, expected_exit_code=0)
    with pytest.raises(AssertionError):
        runner.invoke(none_exit, expected_exit_code=1)


def test_ac11_catch_exceptions_true():
    r = runner.invoke(boom, catch_exceptions=True, expected_exit_code=1)
    assert r.exit_code == 1
    with pytest.raises(AssertionError, match="ValueError: kaboom"):
        runner.invoke(boom, catch_exceptions=True, expected_exit_code=0)


def test_ac12_catch_exceptions_false_propagates():
    with pytest.raises(ValueError, match="kaboom"):
        runner.invoke(boom, catch_exceptions=False, expected_exit_code=0)
    with pytest.raises(AssertionError):
        runner.invoke(hello, [], catch_exceptions=False, expected_exit_code=0)
    runner.invoke(hello, [], catch_exceptions=False, expected_exit_code=2)


def test_ac13_constructor_catch_exceptions():
    r = CliRunner(catch_exceptions=False)
    with pytest.raises(ValueError, match="kaboom"):
        r.invoke(boom, expected_exit_code=0)
    r2 = CliRunner(catch_exceptions=True)
    assert r2.invoke(boom, expected_exit_code=1).exit_code == 1


def test_ac14_command_runs_even_if_expectation_wrong():
    calls = []

    @click.command()
    def cmd():
        calls.append(1)

    with pytest.raises(AssertionError):
        runner.invoke(cmd, expected_exit_code=9)
    assert calls == [1]


def test_ac15_check_exit_code():
    r = runner.invoke(hello, ["Ada"])
    assert r.check_exit_code(0) is r
    assert runner.invoke(hello, ["Ada"]).check_exit_code(0).output == "Hello Ada\n"
    r = runner.invoke(hello, [])
    with pytest.raises(AssertionError, match="Missing argument 'NAME'"):
        r.check_exit_code(1)
    with pytest.raises(AssertionError, match="ValueError: kaboom"):
        runner.invoke(boom).check_exit_code(0)


def test_ac16_identical_messages():
    with pytest.raises(AssertionError) as a:
        runner.invoke(leave, ["3"], expected_exit_code=0)
    with pytest.raises(AssertionError) as b:
        runner.invoke(leave, ["3"]).check_exit_code(0)
    assert str(a.value) == str(b.value)


def test_ac17_check_does_not_modify():
    r = runner.invoke(boom)
    before = (r.exit_code, r.exception, r.output, r.stdout, r.stderr)
    for _ in range(2):
        with pytest.raises(AssertionError):
            r.check_exit_code(0)
    assert (r.exit_code, r.exception, r.output, r.stdout, r.stderr) == before
    assert r.check_exit_code(1) is r
    assert r.check_exit_code(1) is r


def test_ac18_not_forwarded_to_main():
    r = runner.invoke(ok, expected_exit_code=0)
    assert r.exception is None
    assert r.exit_code == 0


def test_ac19_existing_behaviour():
    r = runner.invoke(boom)
    assert r.exit_code == 1
    assert isinstance(r.exception, ValueError)
    assert r.exc_info is not None
    assert r.stdout == "starting\n"
    assert r.stderr == "err-text\n"
