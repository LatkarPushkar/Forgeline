import click
import pytest
from click.testing import CliRunner

MISMATCH = "Error: The two entered values do not match.\n"


def run(inp, default="bob", type=None, hide_input=False, cp=True):
    @click.command()
    def cmd():
        v = click.prompt(
            "N", default=default, type=type, confirmation_prompt=cp,
            hide_input=hide_input,
        )
        click.echo(f"got={v!r}")

    return CliRunner().invoke(cmd, input=inp)


def test_ac1_string_default_enter_enter():
    r = run("\n\n")
    assert r.exit_code == 0
    assert r.output.endswith("got='bob'\n")


def test_ac2_int_default_enter_and_typed_default():
    r = run("\n5\n", default=5, type=int)
    assert r.exit_code == 0
    assert r.output == "N [5]: \nRepeat for confirmation: 5\ngot=5\n"
    r = run("\n\n", default=5, type=int)
    assert r.exit_code == 0
    assert r.output.endswith("got=5\n")


def test_ac3_typed_default_text():
    r = run("\nbob\n")
    assert r.exit_code == 0
    assert r.output.endswith("got='bob'\n")


def test_ac4_default_used_mismatch_restarts():
    r = run("\nalice\n\n\n")
    assert r.exit_code == 0
    assert r.output.count(MISMATCH) == 1
    assert r.output.endswith("got='bob'\n")


def test_ac5_typed_must_match_exactly():
    r = run("carol\ndave\ncarol\ncarol\n")
    assert r.exit_code == 0
    assert r.output.count(MISMATCH) == 1
    assert r.output.endswith("got='carol'\n")


def test_ac5_empty_confirmation_reasks_without_error():
    r = run("carol\n\ncarol\n")
    assert r.exit_code == 0
    assert MISMATCH not in r.output
    assert r.output.count("Repeat for confirmation") == 2


def test_ac5_typed_int_matches_and_str_default_mismatch():
    r = run("7\n7\n", default=5, type=int)
    assert r.exit_code == 0
    assert r.output.endswith("got=7\n")
    r = run("7\n5\n7\n7\n", default=5, type=int)
    assert r.output.count(MISMATCH) == 1
    assert r.output.endswith("got=7\n")


def test_ac5_typed_equal_to_default_empty_confirmation_reasks():
    r = run("bob\n\nbob\n")
    assert r.exit_code == 0
    assert MISMATCH not in r.output
    assert r.output.count("Repeat for confirmation") == 2


def test_ac6_raw_string_comparison():
    r = run("5\n5\n", default=5, type=int)
    assert r.exit_code == 0
    assert r.output.endswith("got=5\n")
    r = run("05\n5\n05\n05\n", default=5, type=int)
    assert r.output.count(MISMATCH) == 1
    assert r.output.endswith("got=5\n")


def test_ac7_default_none():
    r = run("\n\ncarol\n\ncarol\n", default=None)
    assert r.exit_code == 0
    assert MISMATCH not in r.output
    assert r.output.endswith("got='carol'\n")


def test_ac8_empty_string_default():
    r = run("\n\n", default="")
    assert r.exit_code == 0
    assert r.output.endswith("got=''\n")
    r = run("\nx\n\n\n", default="")
    assert r.output.count(MISMATCH) == 1


def test_ac9_hide_input():
    r = run("\n\n", hide_input=True)
    assert r.exit_code == 0
    assert r.output.endswith("got='bob'\n")
    r = run("\nalice\n\n\n", hide_input=True)
    assert r.output.count(MISMATCH) == 1
    assert "alice" not in r.output
    assert r.output.endswith("got='bob'\n")


def test_ac10_default_conversion_failure():
    r = run("\n", default="abc", type=int)
    assert r.exit_code == 1
    assert "Repeat for confirmation" not in r.output
    assert "Error:" in r.output


def test_ac11_custom_confirmation_text():
    r = run("\n\n", cp="Again")
    assert r.exit_code == 0
    assert r.output == "N [bob]: \nAgain: \ngot='bob'\n"


def test_ac12_option():
    @click.command()
    @click.option("--name", prompt=True, default="bob", confirmation_prompt=True)
    def hello(name):
        click.echo(f"Hello {name}")

    r = CliRunner().invoke(hello, input="\n\n")
    assert r.exit_code == 0
    assert r.output == "Name [bob]: \nRepeat for confirmation: \nHello bob\n"


def test_ac13_no_confirmation():
    r = run("\n", cp=False)
    assert r.output == "N [bob]: \ngot='bob'\n"
