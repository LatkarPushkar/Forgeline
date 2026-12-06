import pytest

import click
from click.testing import CliRunner

TOO_MANY = "Error: too many invalid attempts."


def run(cmd, inp, **kw):
    return CliRunner().invoke(cmd, input=inp, **kw)


def make_prompt(**kw):
    @click.command()
    def cli():
        click.echo(f"got={click.prompt('Age', **kw)!r}")

    return cli


def make_confirm(**kw):
    @click.command()
    def cli():
        click.echo(f"got={click.confirm('Continue?', **kw)!r}")

    return cli


BAD = [0, -1, 2.0, "3", True, False]


@pytest.mark.parametrize("bad", BAD)
def test_c3_prompt_invalid_value(bad):
    with pytest.raises(ValueError):
        click.prompt("x", max_attempts=bad)


@pytest.mark.parametrize("bad", BAD)
def test_c3_confirm_invalid_value(bad):
    with pytest.raises(ValueError):
        click.confirm("x", max_attempts=bad)


@pytest.mark.parametrize("bad", BAD)
def test_c23_option_invalid_value(bad):
    with pytest.raises(ValueError):
        click.Option(["--n"], prompt=True, prompt_max_attempts=bad)
    with pytest.raises(ValueError):
        click.option("--n", prompt=True, prompt_max_attempts=bad)


def test_c26_validated_without_prompt():
    with pytest.raises(ValueError):
        click.Option(["--n"], prompt_max_attempts=0)
    opt = click.Option(["--n"], prompt_max_attempts=3)
    assert opt.prompt_max_attempts == 3


def test_c2_option_default_none():
    assert click.Option(["--n"]).prompt_max_attempts is None


def test_c4_validation_before_io():
    r = run(make_prompt(max_attempts=0), "5\n")
    assert isinstance(r.exception, ValueError)
    assert r.output == ""
    r = run(make_confirm(max_attempts=0), "y\n")
    assert isinstance(r.exception, ValueError)
    assert r.output == ""


def test_c1_c2_unlimited():
    inp = "a\n" * 20 + "7\n"
    for kw in ({}, {"max_attempts": None}):
        r = run(make_prompt(type=int, **kw), inp)
        assert r.exit_code == 0
        assert r.output.endswith("got=7\n")
    r = run(make_confirm(max_attempts=None), "x\n" * 20 + "y\n")
    assert r.exit_code == 0
    assert TOO_MANY not in r.output


def test_c5_c6_c18_c19_prompt_exhausted():
    r = run(make_prompt(type=int, max_attempts=2), "a\nb\n")
    assert r.exit_code == 1
    assert r.output == (
        "Age: a\n"
        "Error: 'a' is not a valid integer.\n"
        "Age: b\n"
        "Error: 'b' is not a valid integer.\n"
        f"{TOO_MANY}\n"
        "Aborted!\n"
    )
    assert r.stderr == f"{TOO_MANY}\nAborted!\n"


def test_c5_one_attempt():
    r = run(make_prompt(type=int, max_attempts=1), "a\n7\n")
    assert r.exit_code == 1
    assert "Age: 7" not in r.output


def test_c8_success_on_last_attempt():
    r = run(make_prompt(type=int, max_attempts=2), "a\n7\n")
    assert r.exit_code == 0
    assert r.output == "Age: a\nError: 'a' is not a valid integer.\nAge: 7\ngot=7\n"
    r = run(make_prompt(type=int, max_attempts=3), "a\nb\n7\n")
    assert r.exit_code == 0 and r.output.endswith("got=7\n")


def test_c6_value_proc_usage_error():
    def proc(v):
        raise click.BadParameter("nope")

    r = run(make_prompt(value_proc=proc, max_attempts=1), "a\n")
    assert r.exit_code == 1
    assert r.output == f"Age: a\nError: nope\n{TOO_MANY}\nAborted!\n"


def test_c9_default_uses_no_attempt():
    @click.command()
    def cli():
        click.echo(click.prompt("Name", default="x", max_attempts=1))

    r = run(cli, "\n")
    assert r.exit_code == 0
    assert r.output == "Name [x]: \nx\n"


def test_c10_empty_without_default_no_attempt():
    r = run(make_prompt(max_attempts=1), "\n\nbob\n")
    assert r.exit_code == 0
    assert "Error" not in r.output
    assert r.output.endswith("got='bob'\n")


def test_c7_confirmation_mismatch():
    @click.command()
    def cli():
        click.prompt(
            "Password", hide_input=True, confirmation_prompt=True, max_attempts=1
        )

    r = run(cli, "a\nb\n")
    assert r.exit_code == 1
    assert "Error: The two entered values do not match." in r.output
    assert r.output.index("do not match") < r.output.index(TOO_MANY)
    assert r.output.endswith(f"{TOO_MANY}\nAborted!\n")


def test_c7_conversion_failure_skips_confirmation():
    @click.command()
    def cli():
        click.prompt("N", type=int, confirmation_prompt=True, max_attempts=1)

    r = run(cli, "a\n")
    assert r.exit_code == 1
    assert "Repeat for confirmation" not in r.output
    assert TOO_MANY in r.output


def test_c7_mismatch_then_success():
    @click.command()
    def cli():
        click.echo(click.prompt("P", confirmation_prompt=True, max_attempts=2))

    r = run(cli, "a\nb\nc\nc\n")
    assert r.exit_code == 0
    assert r.output.endswith("c\n")
    assert TOO_MANY not in r.output


def test_c11_both_empty_no_attempt():
    @click.command()
    def cli():
        click.echo(
            click.prompt(
                "P", default="", confirmation_prompt=True, max_attempts=1
            )
            == ""
        )

    # empty default is not None: empty answers fall back to it
    r = run(cli, "\n\n")
    assert r.exit_code == 0
    assert TOO_MANY not in r.output


def test_c12_per_call():
    @click.command()
    def cli():
        for _ in range(2):
            click.echo(click.prompt("N", type=int, max_attempts=2))

    r = run(cli, "a\n1\na\n2\n")
    assert r.exit_code == 0
    assert r.output.endswith("1\nN: a\nError: 'a' is not a valid integer.\nN: 2\n2\n")


def test_c17_err_stream_and_too_many_on_stderr():
    @click.command()
    def cli():
        click.prompt("N", type=int, max_attempts=1, err=True)

    r = run(cli, "a\n")
    assert r.exit_code == 1
    assert "Error: 'a' is not a valid integer." in r.stderr
    assert r.stderr.count(TOO_MANY) == 1
    r2 = run(make_prompt(type=int, max_attempts=1), "a\n")
    assert TOO_MANY not in r2.stdout
    assert TOO_MANY in r2.stderr


def test_c13_c18_confirm_exhausted():
    r = run(make_confirm(max_attempts=2), "x\nmaybe\n")
    assert r.exit_code == 1
    assert r.output == (
        "Continue? [y/N]: x\n"
        "Error: invalid input\n"
        "Continue? [y/N]: maybe\n"
        "Error: invalid input\n"
        f"{TOO_MANY}\n"
        "Aborted!\n"
    )


def test_c13_valid_answers_case_whitespace():
    for ans, exp in [(" YES \n", True), ("No\n", False), ("y\n", True)]:
        r = run(make_confirm(max_attempts=1), ans)
        assert r.exit_code == 0
        assert r.output.endswith(f"got={exp!r}\n")


def test_c13_success_on_last_attempt():
    r = run(make_confirm(max_attempts=2), "x\ny\n")
    assert r.exit_code == 0
    assert r.output.endswith("got=True\n")


@pytest.mark.parametrize("default", [True, False])
def test_c14_empty_with_default(default):
    r = run(make_confirm(default=default, max_attempts=1), "\n")
    assert r.exit_code == 0
    assert r.output.endswith(f"got={default!r}\n")


def test_c15_empty_without_default_counts():
    r = run(make_confirm(default=None, max_attempts=1), "\ny\n")
    assert r.exit_code == 1
    assert r.output == (
        f"Continue? [y/n]: \nError: invalid input\n{TOO_MANY}\nAborted!\n"
    )


def test_c16_abort_on_no_has_no_too_many():
    r = run(make_confirm(abort=True, max_attempts=1), "n\n")
    assert r.exit_code == 1
    assert TOO_MANY not in r.output
    assert r.output.endswith("Aborted!\n")


def test_c20_eof_no_message():
    r = run(make_prompt(type=int, max_attempts=3), "a\n")
    assert r.exit_code == 1
    assert TOO_MANY not in r.output
    assert "Aborted!" in r.output
    r = run(make_confirm(max_attempts=3), "x\n")
    assert r.exit_code == 1
    assert TOO_MANY not in r.output


def test_c20_direct_call_raises_abort_without_message():
    @click.command()
    def cli():
        click.prompt("N", type=int, max_attempts=2)

    r = CliRunner().invoke(cli, input="bad\nbad\n", standalone_mode=False)
    assert isinstance(r.exception, click.Abort)
    assert r.exception.args == ()


def test_c9_default_failing_conversion_uses_attempt():
    @click.command()
    def cli():
        click.prompt("N", type=int, default="x", max_attempts=1)

    r = run(cli, "\n7\n")
    assert r.exit_code == 1
    assert TOO_MANY in r.output
    assert "N [x]: 7" not in r.output


def test_c17_hidden_input_masked_in_attempt_error():
    @click.command()
    def cli():
        click.prompt("Secret", type=int, hide_input=True, max_attempts=1)

    r = run(cli, "hunter2\n")
    assert r.exit_code == 1
    assert "hunter2" not in r.output
    assert TOO_MANY in r.output


def test_c2_option_none_equals_omitted_when_prompting():
    outs = [
        run(make_opt(**kw), "a\n" * 3 + "5\n").output
        for kw in ({}, {"prompt_max_attempts": None})
    ]
    assert outs[0] == outs[1]
    assert outs[0].endswith("5\n")
    assert TOO_MANY not in outs[0]


def make_opt(**kw):
    @click.command()
    @click.option("--n", prompt=True, type=int, **kw)
    def cli(n):
        click.echo(n)

    return cli


def test_c21_c25_option_exhausted():
    r = run(make_opt(prompt_max_attempts=1), "x\n")
    assert r.exit_code == 1
    assert r.output == (
        "N: x\nError: 'x' is not a valid integer.\n" f"{TOO_MANY}\nAborted!\n"
    )


def test_c21_option_success():
    r = run(make_opt(prompt_max_attempts=1), "5\n")
    assert r.exit_code == 0
    assert r.output == "N: 5\n5\n"


def test_c22_bool_flag_option():
    @click.command()
    @click.option("--yes/--no", prompt="Sure", prompt_max_attempts=1)
    def cli(yes):
        click.echo(yes)

    r = run(cli, "x\n")
    assert r.exit_code == 1
    assert r.output == (
        f"Sure [y/N]: x\nError: invalid input\n{TOO_MANY}\nAborted!\n"
    )


def test_c24_no_prompt_when_supplied():
    cmd = make_opt(prompt_max_attempts=1)
    r = run(cmd, "", args=["--n", "4"])
    assert r.exit_code == 0 and r.output == "4\n"

    @click.command()
    @click.option("--n", prompt=True, type=int, envvar="N_VAL", prompt_max_attempts=1)
    def env_cli(n):
        click.echo(n)

    r = run(env_cli, "", env={"N_VAL": "6"})
    assert r.exit_code == 0
    assert r.output == "6\n"

    @click.command()
    @click.option("--n", default=3, type=int, prompt_max_attempts=1)
    def no_prompt_cli(n):
        click.echo(n)

    r = run(no_prompt_cli, "")
    assert r.exit_code == 0
    assert r.output == "3\n"


def test_c24_default_still_prompts_and_empty_uses_default():
    @click.command()
    @click.option("--n", prompt=True, default=3, prompt_max_attempts=1)
    def cli(n):
        click.echo(n)

    r = run(cli, "\n")
    assert r.exit_code == 0
    assert r.output == "N [3]: \n3\n"


def test_c27_argument_rejects():
    assert click.Option(["--a"], prompt_max_attempts=1).prompt_max_attempts == 1
    with pytest.raises(TypeError):
        click.Argument(["a"], prompt_max_attempts=1)
