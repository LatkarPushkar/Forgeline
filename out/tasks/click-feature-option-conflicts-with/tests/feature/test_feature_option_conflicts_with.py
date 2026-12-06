import click
import pytest
from click.testing import CliRunner

ERR = "Error: Option '--json' cannot be used with '--csv'.\n"


def make(json_kw=None, csv_kw=None, **cmd_kw):
    @click.command(**cmd_kw)
    @click.option("--json", "json_", **(json_kw or {"is_flag": True}))
    @click.option("--csv", **(csv_kw if csv_kw is not None else {"is_flag": True}))
    def cmd(json_, csv):
        click.echo("ok")

    return cmd


def run(cmd, args, **kw):
    return CliRunner().invoke(cmd, args, **kw)


def test_ac1_decorator_and_class_accept_keyword():
    opt = click.Option(["--a"], conflicts_with=["b"])
    assert opt.conflicts_with == ["b"]
    cmd = make({"is_flag": True, "conflicts_with": ["csv"]})
    assert run(cmd, ["--json", "--csv"]).exit_code == 2


def test_ac2_default_none_and_empty_no_checks():
    assert click.Option(["--a"]).conflicts_with is None
    assert click.Option(["--a"], conflicts_with=[]).conflicts_with is None
    assert click.Option(["--a"], conflicts_with=()).conflicts_with is None
    cmd = make({"is_flag": True, "conflicts_with": []})
    assert run(cmd, ["--json", "--csv"]).output == "ok\n"


def test_ac3_tuple_accepted_and_normalised_to_list():
    opt = click.Option(["--a"], conflicts_with=("b", "c"))
    assert opt.conflicts_with == ["b", "c"]


def test_ac4_commandline_both():
    cmd = make({"is_flag": True, "conflicts_with": ["csv"]})
    res = run(cmd, ["--json", "--csv"])
    assert res.exit_code == 2
    assert ERR in res.output


def test_ac4_commandline_and_environment():
    cmd = make(
        {"is_flag": True, "conflicts_with": ["csv"]},
        {"is_flag": True, "envvar": "CSV"},
    )
    assert run(cmd, ["--json"], env={"CSV": "1"}).exit_code == 2


def test_ac4_auto_envvar_prefix():
    cmd = make({"is_flag": True, "conflicts_with": ["csv"]})
    res = run(cmd, ["--json"], env={"APP_CSV": "1"}, auto_envvar_prefix="APP")
    assert res.exit_code == 2


def test_ac4_both_environment():
    cmd = make(
        {"is_flag": True, "conflicts_with": ["csv"], "envvar": "JS"},
        {"is_flag": True, "envvar": "CSV"},
    )
    assert run(cmd, [], env={"JS": "1", "CSV": "1"}).exit_code == 2


def test_ac5_default_never_conflicts():
    cmd = make(
        {"is_flag": True, "conflicts_with": ["csv"]}, {"default": "x"}
    )
    res = run(cmd, ["--json"])
    assert (res.exit_code, res.output) == (0, "ok\n")


def test_ac5_default_map_never_conflicts():
    cmd = make({"is_flag": True, "conflicts_with": ["csv"]}, {"default": None})
    res = run(cmd, ["--json"], default_map={"csv": "x"})
    assert (res.exit_code, res.output) == (0, "ok\n")


def test_ac5_both_defaults():
    cmd = make(
        {"default": "a", "conflicts_with": ["csv"]}, {"default": "b"}
    )
    assert run(cmd, []).exit_code == 0


def test_ac5_prompt_never_conflicts():
    cmd = make({"is_flag": True, "conflicts_with": ["csv"]}, {"prompt": True})
    res = run(cmd, ["--json"], input="x\n")
    assert res.exit_code == 0
    assert res.output.endswith("ok\n")


def test_ac6_symmetric_either_order():
    cmd = make({"is_flag": True, "conflicts_with": ["csv"]}, {})
    for args in (["--csv", "x", "--json"], ["--json", "--csv", "x"]):
        res = run(cmd, args)
        assert res.exit_code == 2
        assert ERR in res.output


def test_ac6_declared_on_later_option_symmetric():
    cmd = make({"is_flag": True}, {"conflicts_with": ["json_"]})
    res = run(cmd, ["--json", "--csv", "x"])
    assert res.exit_code == 2
    assert "Error: Option '--csv' cannot be used with '--json'.\n" in res.output


def test_ac7_mutual_single_error():
    cmd = make(
        {"is_flag": True, "conflicts_with": ["csv"]},
        {"conflicts_with": ["json_"]},
    )
    res = run(cmd, ["--json", "--csv", "x"])
    assert res.exit_code == 2
    assert res.output.count("Error:") == 1


def test_ac8_message_format():
    cmd = make({"is_flag": True, "conflicts_with": ["csv"]})
    res = run(cmd, ["--csv", "--json"])
    assert res.exit_code == 2
    assert res.output == (
        "Usage: cmd [OPTIONS]\n"
        "Try 'cmd --help' for help.\n\n"
        "Error: Option '--json' cannot be used with '--csv'.\n"
    )
    assert isinstance(res.exception, SystemExit)


def test_ac8_multiple_option_strings_joined():
    @click.command()
    @click.option("-j", "--json", "json_", is_flag=True, conflicts_with=["c"])
    @click.option("-c", "--csv", "c", is_flag=True)
    def cmd(json_, c):
        pass

    res = run(cmd, ["-j", "-c"])
    assert "Error: Option '-j' / '--json' cannot be used with '-c' / '--csv'.\n" in (
        res.output
    )


def test_ac8_argument_uses_human_readable_name():
    @click.command()
    @click.option("--json", is_flag=True, conflicts_with=["path"])
    @click.argument("path", required=False)
    def cmd(json, path):
        pass

    res = run(cmd, ["--json", "file"])
    assert res.exit_code == 2
    assert "Error: Option '--json' cannot be used with 'PATH'.\n" in res.output


def test_ac9_unknown_name_raises_type_error():
    @click.command()
    @click.option("--a", conflicts_with=["nope"])
    def cmd(a):
        pass

    res = run(cmd, [])
    assert isinstance(res.exception, TypeError)
    assert "nope" in str(res.exception)


def test_ac9_help_not_affected():
    @click.command()
    @click.option("--a", conflicts_with=["nope"])
    def cmd(a):
        pass

    res = run(cmd, ["--help"])
    assert res.exit_code == 0
    assert "Usage:" in res.output


def test_ac10_self_reference_raises_type_error():
    @click.command()
    @click.option("--a", conflicts_with=["a"])
    def cmd(a):
        pass

    res = run(cmd, [])
    assert isinstance(res.exception, TypeError)


def test_ac11_callbacks_run_before_conflict_and_command_does_not():
    calls = []

    def cb(ctx, param, value):
        click.echo(f"cb {param.name}")
        return value

    @click.command()
    @click.option("--a", is_flag=True, callback=cb, conflicts_with=["b"])
    @click.option("--b", is_flag=True, callback=cb)
    def cmd(a, b):
        calls.append(1)

    res = run(cmd, ["--a", "--b"])
    assert res.exit_code == 2
    assert "cb a\n" in res.output and "cb b\n" in res.output
    assert calls == []


def test_ac12_callback_failure_takes_precedence():
    def cb(ctx, param, value):
        if value:
            raise click.BadParameter("bad one")
        return value

    cmd = make({"is_flag": True, "conflicts_with": ["csv"]}, {"is_flag": True, "callback": cb})
    res = run(cmd, ["--json", "--csv"])
    assert res.exit_code == 2
    assert "bad one" in res.output
    assert "cannot be used with" not in res.output


def test_ac12_type_conversion_failure_takes_precedence():
    cmd = make({"is_flag": True, "conflicts_with": ["csv"]}, {"type": int})
    res = run(cmd, ["--json", "--csv", "abc"])
    assert "not a valid integer" in res.output
    assert "cannot be used with" not in res.output


def test_ac13_secondary_flag_form():
    @click.command()
    @click.option("--shout/--no-shout", conflicts_with=["quiet"])
    @click.option("--quiet", is_flag=True)
    def cmd(shout, quiet):
        pass

    for flag in ("--shout", "--no-shout"):
        res = run(cmd, [flag, "--quiet"])
        assert res.exit_code == 2
        assert "Error: Option '--shout' cannot be used with '--quiet'." in res.output
        assert "no-shout" not in res.output


def test_ac14_flag_default_true_never_conflicts():
    @click.command()
    @click.option("--shout/--no-shout", default=True, conflicts_with=["quiet"])
    @click.option("--quiet/--loud", default=True)
    def cmd(shout, quiet):
        click.echo("ok")

    res = run(cmd, [])
    assert (res.exit_code, res.output) == (0, "ok\n")


def test_ac15_first_listed_conflict_reported():
    @click.command()
    @click.option("--x", is_flag=True, conflicts_with=["b", "a"])
    @click.option("--a", is_flag=True)
    @click.option("--b", is_flag=True)
    def cmd(x, a, b):
        pass

    res = run(cmd, ["--x", "--a", "--b"])
    assert res.output.count("Error:") == 1
    assert "Error: Option '--x' cannot be used with '--b'." in res.output
    res = run(cmd, ["--x", "--a"])
    assert "Error: Option '--x' cannot be used with '--a'." in res.output


def test_ac16_multiple_count_nargs():
    @click.command()
    @click.option("--m", multiple=True, conflicts_with=["v", "p"])
    @click.option("-v", "--v", count=True)
    @click.option("--p", nargs=2)
    def cmd(m, v, p):
        click.echo("ok")

    assert run(cmd, ["--m", "1", "--m", "2"]).output == "ok\n"
    assert run(cmd, ["--m", "1", "-v"]).exit_code == 2
    assert run(cmd, ["--m", "1", "--p", "a", "b"]).exit_code == 2


def test_ac16_count_env_conflict():
    @click.command()
    @click.option("--m", multiple=True, conflicts_with=["v"])
    @click.option("--v", count=True, envvar="VV")
    def cmd(m, v):
        pass

    assert run(cmd, ["--m", "1"], env={"VV": "2"}).exit_code == 2


def test_ac17_parent_group_param_not_visible():
    @click.group()
    @click.option("--g", is_flag=True)
    def grp(g):
        pass

    @grp.command()
    @click.option("--a", is_flag=True, conflicts_with=["g"])
    def sub(a):
        pass

    res = run(grp, ["--g", "sub"])
    assert isinstance(res.exception, TypeError)
    assert "'g'" in str(res.exception)


def test_ac18_resilient_parsing_no_error():
    cmd = make({"is_flag": True, "conflicts_with": ["csv"]})
    ctx = cmd.make_context("cmd", ["--json", "--csv"], resilient_parsing=True)
    assert ctx.params["json_"] is True and ctx.params["csv"] is True


def test_ac19_info_dict():
    opt = click.Option(["--a"], conflicts_with=["b", "c"])
    assert opt.to_info_dict()["conflicts_with"] == ["b", "c"]
    assert "conflicts_with" not in click.Option(["--a"]).to_info_dict()


def test_ac20_unrelated_behaviour_unchanged():
    @click.command()
    @click.option("--a", required=True)
    def cmd(a):
        pass

    res = run(cmd, [])
    assert res.exit_code == 2
    assert "Missing option '--a'." in res.output
