import enum

import pytest
from click.testing import CliRunner

import click
from click.shell_completion import CompletionItem
from click.shell_completion import ShellComplete


class Color(enum.Enum):
    RED = 1
    BLUE = 2


def _cmd(choice, **kw):
    @click.command()
    @click.option("--mode", type=choice, **kw)
    def cli(mode):
        pass

    return cli


def _complete(cli, shell, incomplete=""):
    comp = ShellComplete(cli, {}, "cli", "_CLI_COMPLETE")
    comp_cls = click.shell_completion.get_completion_class(shell)
    comp = comp_cls(cli, {}, "cli", "_CLI_COMPLETE")
    comp.get_completion_args = lambda: (["--mode"], incomplete)
    return comp.complete()


def _items(choice, incomplete="", **kw):
    cli = _cmd(choice)
    return choice.shell_complete(click.Context(cli), cli.params[0], incomplete)


def test_c1_default_none_and_empty():
    assert click.Choice(["a"]).descriptions == {}
    assert click.Choice(["a"], descriptions={}).descriptions == {}
    assert click.Choice(["a"], descriptions=None).descriptions == {}


def test_c2_partial_descriptions_ok():
    c = click.Choice(["fast", "safe"], descriptions={"fast": "Skip checks"})
    assert c.descriptions == {"fast": "Skip checks"}


def test_c3_unknown_key_raises():
    with pytest.raises(ValueError, match="'slow'"):
        click.Choice(["fast", "safe"], descriptions={"slow": "x"})


def test_c4_enum_member_or_name_keys():
    a = click.Choice(Color, descriptions={Color.RED: "r"})
    b = click.Choice(Color, descriptions={"RED": "r"})
    assert a.descriptions == b.descriptions == {Color.RED: "r"}
    with pytest.raises(ValueError):
        click.Choice(Color, descriptions={"GREEN": "g"})


def test_c5_member_and_name_member_wins():
    c = click.Choice(Color, descriptions={"RED": "name", Color.RED: "member"})
    assert c.descriptions == {Color.RED: "member"}
    c = click.Choice(Color, descriptions={Color.RED: "member", "RED": "name"})
    assert c.descriptions == {Color.RED: "member"}


def test_c6_exact_matching_ignores_case_insensitivity():
    with pytest.raises(ValueError):
        click.Choice(["fast"], case_sensitive=False, descriptions={"FAST": "x"})


def test_c8_c9_completion_items():
    c = click.Choice(["fast", "safe"], descriptions={"fast": "Skip checks"})
    items = _items(c)
    assert [(i.value, i.help) for i in items] == [
        ("fast", "Skip checks"),
        ("safe", None),
    ]


def test_c10_empty_description_is_no_help():
    c = click.Choice(["fast", "safe"], descriptions={"fast": ""})
    assert _items(c)[0].help is None


def test_c11_filtering_and_order():
    c = click.Choice(["bb", "ba", "ca"], descriptions={"ba": "x"})
    assert [(i.value, i.help) for i in _items(c, "b")] == [("bb", None), ("ba", "x")]


def test_c12_case_insensitive():
    c = click.Choice(["Fast"], case_sensitive=False, descriptions={"Fast": "Skip"})
    items = _items(c, "FA")
    assert [(i.value, i.help) for i in items] == [("fast", "Skip")]


def test_c13_enum_completion():
    c = click.Choice(Color, descriptions={"BLUE": "b"})
    assert [(i.value, i.help) for i in _items(c)] == [("RED", None), ("BLUE", "b")]


def test_c14_shell_outputs():
    plain = _cmd(click.Choice(["fast", "safe"]))
    desc = _cmd(click.Choice(["fast", "safe"], descriptions={"fast": "Skip checks"}))
    assert _complete(desc, "bash") == _complete(plain, "bash")
    assert _complete(desc, "fish") == "plain,fast\tSkip checks\nplain,safe"
    assert _complete(plain, "fish") == "plain,fast\nplain,safe"
    assert _complete(desc, "zsh") == "plain\nfast\nSkip checks\nplain\nsafe\n_"


HELP_CHOICE = click.Choice(
    ["fast", "safe"], descriptions={"fast": "Skip checks", "safe": "Run all checks"}
)


def _help(cli):
    return CliRunner().invoke(cli, ["--help"]).output


def test_c15_c17_help_lines():
    out = _help(_cmd(HELP_CHOICE, help="Run mode."))
    assert (
        "  --mode [fast|safe]  Run mode.\n"
        "                        fast: Skip checks\n"
        "                        safe: Run all checks\n"
    ) in out


def test_c15_undescribed_and_empty_not_listed():
    c = click.Choice(["fast", "safe", "x"], descriptions={"fast": "F", "safe": ""})
    out = _help(_cmd(c, help="Run."))
    assert "fast: F" in out
    assert "safe:" not in out and "x:" not in out


def test_c16_after_default_suffix():
    out = _help(_cmd(HELP_CHOICE, help="Run mode.", default="fast", show_default=True))
    assert (
        "Run mode.  [default: fast]\n"
        "                        fast: Skip checks\n"
        "                        safe: Run all checks\n"
    ) in out


def test_c17_no_help_text():
    out = _help(_cmd(HELP_CHOICE))
    assert (
        "  --mode [fast|safe]\n"
        "                        fast: Skip checks\n"
        "                        safe: Run all checks\n"
    ) in out


def test_c15_enum_names_in_help():
    out = _help(_cmd(click.Choice(Color, descriptions={Color.RED: "warm"}), help="C"))
    assert "  --mode [RED|BLUE]  C\n                       RED: warm\n" in out


def test_c18_show_choices_false():
    c = click.Choice(["fast", "safe"], descriptions={"fast": "Skip checks"})
    out = _help(_cmd(c, help="Run mode.", show_choices=False))
    assert "Skip checks" not in out
    assert _items(c)[0].help == "Skip checks"


def test_c19_no_descriptions_help_unchanged():
    out = _help(_cmd(click.Choice(["fast", "safe"]), help="Run mode."))
    assert "  --mode [fast|safe]  Run mode.\n" in out
    assert ": " not in out.split("Options:")[1].split("--help")[0].replace(
        "Run mode.", ""
    ).replace("--mode [fast|safe]", "")


def test_c20_argument_help_unlisted_completion_kept():
    @click.command()
    @click.argument("m", type=HELP_CHOICE)
    def cli(m):
        pass

    assert "Skip checks" not in _help(cli)
    items = HELP_CHOICE.shell_complete(click.Context(cli), cli.params[0], "")
    assert items[0].help == "Skip checks"


def test_c21_newline_not_reflowed():
    c = click.Choice(["a"], descriptions={"a": "one\ntwo"})
    out = _help(_cmd(c, help="H"))
    assert "a: one\n" in out
    assert "two\n" in out


def test_c22_info_dict():
    c = click.Choice(["a", "b"], descriptions={"a": "A"})
    info = c.to_info_dict()
    assert info["descriptions"] == {"a": "A"}
    assert type(info["descriptions"]) is dict
    assert info["choices"] == ("a", "b") and info["case_sensitive"] is True
    assert "descriptions" not in click.Choice(["a"]).to_info_dict()
    e = click.Choice(Color, descriptions={"RED": "r"}).to_info_dict()
    assert e["descriptions"] == {Color.RED: "r"}


def test_c23_command_info_dict():
    cli = _cmd(click.Choice(["a"], descriptions={"a": "A"}))
    ctx = click.Context(cli)
    param = cli.to_info_dict(ctx)["params"][0]
    assert param["type"]["descriptions"] == {"a": "A"}


def test_c24_unchanged_messages():
    c = click.Choice(["fast", "safe"], descriptions={"fast": "Skip"})
    cli = _cmd(c)
    r = CliRunner().invoke(cli, ["--mode", "x"])
    assert r.exit_code == 2
    assert "'x' is not one of 'fast', 'safe'." in r.output
    assert repr(c) == "Choice(['fast', 'safe'])"
    assert c.get_metavar(cli.params[0], click.Context(cli)) == "[fast|safe]"


def test_c25_positional_compat_and_attribute():
    c = click.Choice(["a"], False)
    assert c.case_sensitive is False
    assert c.descriptions == {}
