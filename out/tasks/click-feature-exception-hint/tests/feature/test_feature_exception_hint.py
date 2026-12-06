import io

import pytest

import click
from click.exceptions import NoArgsIsHelpError
from click.testing import CliRunner

SUBCLASS_FACTORIES = [
    lambda **k: click.UsageError("m", **k),
    lambda **k: click.BadParameter("m", **k),
    lambda **k: click.MissingParameter("m", **k),
    lambda **k: click.NoSuchOption("--x", **k),
    lambda **k: click.NoSuchCommand("x", **k),
    lambda **k: click.BadOptionUsage("--x", "m", **k),
    lambda **k: click.BadArgumentUsage("m", **k),
    lambda **k: click.FileError("a.txt", **k),
]


def _show(exc):
    buf = io.StringIO()
    exc.show(file=buf)
    return buf.getvalue()


def _run(exc_factory, color=False):
    @click.command()
    def cli():
        raise exc_factory()

    return CliRunner().invoke(cli, [], color=color)


# 1, 2
def test_ac1_hint_stored():
    assert click.ClickException("m", hint="h").hint == "h"


def test_ac2_hint_default_none():
    assert click.ClickException("m").hint is None


# 3
def test_ac3_subclasses_store_hint():
    ctx = click.Context(click.Command("c"))
    assert click.UsageError("m", ctx, hint="h").hint == "h"
    assert click.BadParameter("m", ctx=None, param=None, param_hint=None, hint="h").hint == "h"
    assert click.MissingParameter("m", hint="h").hint == "h"
    assert click.NoSuchOption("--x", hint="h").hint == "h"
    assert click.NoSuchCommand("x", hint="h").hint == "h"
    assert click.BadOptionUsage("--x", "m", hint="h").hint == "h"
    assert click.BadArgumentUsage("m", hint="h").hint == "h"
    assert NoArgsIsHelpError(ctx, hint="h").hint == "h"
    assert click.FileError("a", fix_hint="h").hint == "h"


def test_ac3_hint_keyword_only():
    ctx = click.Context(click.Command("c"))
    assert click.ClickException("m", hint="h").hint == "h"
    with pytest.raises(TypeError):
        click.ClickException("m", "h")
    with pytest.raises(TypeError):
        click.UsageError("m", ctx, "h")
    with pytest.raises(TypeError):
        click.BadParameter("m", None, None, None, "h")
    with pytest.raises(TypeError):
        NoArgsIsHelpError(ctx, "h")
    with pytest.raises(TypeError):
        click.FileError("a", None, "h")


def test_ac3_param_hint_independent():
    e = click.BadParameter("m", param_hint="--count", hint="h")
    assert e.param_hint == "--count"
    assert e.hint == "h"
    assert e.format_message() == "Invalid value for --count: m"


def test_ac3_no_args_is_help_show_unchanged():
    @click.group()
    def cli():
        pass

    ctx = click.Context(cli)
    plain = _show(NoArgsIsHelpError(ctx))
    exc = NoArgsIsHelpError(ctx, hint="h")
    out = io.StringIO()
    exc.show(file=out)
    assert out.getvalue() == plain
    assert "Hint" not in out.getvalue()
    assert exc.exit_code == 2


# 4
def test_ac4_default_exit_codes():
    assert click.ClickException("m", hint="h").exit_code == 1
    assert click.UsageError("m", hint="h").exit_code == 2
    assert click.FileError("a", fix_hint="h").exit_code == 1
    assert click.ClickException("m").exit_code == 1
    assert click.UsageError("m").exit_code == 2


# 5
def test_ac5_message_excludes_hint():
    e = click.ClickException("m", hint="h")
    assert e.format_message() == "m"
    assert str(e) == "m"
    assert e.message == "m"


@pytest.mark.parametrize("factory", SUBCLASS_FACTORIES)
def test_ac5_subclasses_message_excludes_hint(factory):
    kw = {"fix_hint": "SECRET"} if factory is SUBCLASS_FACTORIES[-1] else {"hint": "SECRET"}
    e = factory(**kw)
    assert "SECRET" not in e.format_message()
    assert "SECRET" not in str(e)
    assert "SECRET" not in e.message
    assert e.hint == "SECRET"


def test_ac5_did_you_mean_suffix_kept():
    e = click.NoSuchOption("--vrebose", possibilities=["--verbose"], hint="h")
    assert e.format_message() == "No such option '--vrebose'. Did you mean '--verbose'?"
    e = click.NoSuchCommand("sta", possibilities=["start"], hint="h")
    assert e.format_message() == "No such command 'sta'. Did you mean 'start'?"


# 6
def test_ac6_show_with_hint_to_file():
    out = _show(click.ClickException("Config not found", hint="Run 'app init' first."))
    assert out == "Error: Config not found\nHint: Run 'app init' first.\n"


def test_ac6_example1_runner():
    r = _run(lambda: click.ClickException("Config not found", hint="Run 'app init' first."))
    assert r.exit_code == 1
    assert r.output == "Error: Config not found\nHint: Run 'app init' first.\n"


# 7
@pytest.mark.parametrize("kw", [{}, {"hint": None}, {"hint": ""}])
def test_ac7_no_hint_output_unchanged(kw):
    e = click.ClickException("m", **kw)
    assert _show(e) == "Error: m\n"
    assert e.hint == kw.get("hint")


# 8
def test_ac8_usage_error_order():
    r = _run(
        lambda: click.UsageError(
            "Need a target.", click.get_current_context(), hint="Pass --target NAME."
        )
    )
    assert r.exit_code == 2
    assert r.output == (
        "Usage: cli [OPTIONS]\n"
        "Try 'cli --help' for help.\n"
        "\n"
        "Error: Need a target.\n"
        "Hint: Pass --target NAME.\n"
    )


def test_ac8_without_hint_unchanged():
    r = _run(lambda: click.UsageError("Need a target.", click.get_current_context()))
    assert click.UsageError("x").hint is None
    assert r.output == (
        "Usage: cli [OPTIONS]\nTry 'cli --help' for help.\n\nError: Need a target.\n"
    )


def test_ac8_no_help_option_no_try_line():
    @click.command(add_help_option=False)
    def cli():
        raise click.UsageError("x", click.get_current_context(), hint="h")

    r = CliRunner().invoke(cli, [])
    assert r.output == "Usage: cli [OPTIONS]\n\nError: x\nHint: h\n"


# 9
def test_ac9_no_ctx():
    assert _show(click.UsageError("m", hint="h")) == "Error: m\nHint: h\n"


# 10
def test_ac10_bad_parameter_callback():
    def check(ctx, param, value):
        if value < 1:
            raise click.BadParameter("must be positive", hint="Use a value of 1 or more.")
        return value

    @click.command()
    @click.option("--count", type=int, callback=check)
    def cli(count):
        pass

    r = CliRunner().invoke(cli, ["--count", "0"])
    assert r.exit_code == 2
    assert r.output == (
        "Usage: cli [OPTIONS]\n"
        "Try 'cli --help' for help.\n"
        "\n"
        "Error: Invalid value for '--count': must be positive\n"
        "Hint: Use a value of 1 or more.\n"
    )


def test_ac10_param_hint_not_on_hint_line():
    out = _show(click.BadParameter("bad", param_hint="--zzz", hint="fix"))
    assert out == "Error: Invalid value for --zzz: bad\nHint: fix\n"


def test_ac10_missing_parameter():
    out = _show(click.MissingParameter(param_hint="--zzz", param_type="option", hint="fix"))
    assert out == "Error: Missing option --zzz.\nHint: fix\n"


# 11
def test_ac11_multiline_hint():
    out = _show(click.ClickException("m", hint="one\n  two\nthree"))
    assert out == "Error: m\nHint: one\n  two\nthree\n"


# 12
def test_ac12_label_translated(monkeypatch):
    import click.exceptions as ex

    monkeypatch.setattr(
        ex, "_", lambda s: {"Hint: {hint}": "Tipp: {hint}"}.get(s, s)
    )
    assert _show(click.ClickException("m", hint="h")) == "Error: m\nTipp: h\n"


# 13, 19, 20, 21
def test_ac13_file_error_example():
    out = _show(click.FileError("a.txt", "no such file", fix_hint="Check the path."))
    assert out == (
        "Error: Could not open file 'a.txt': no such file\nHint: Check the path.\n"
    )


def test_ac19_file_error_reason_unchanged():
    assert click.FileError("a.txt").format_message() == (
        "Could not open file 'a.txt': unknown error"
    )
    e = click.FileError("a.txt", "denied")
    assert e.hint is None
    assert e.format_message() == "Could not open file 'a.txt': denied"
    assert _show(e) == "Error: Could not open file 'a.txt': denied\n"


def test_ac20_fix_hint_stored_separately():
    e = click.FileError("a.txt", "no such file", fix_hint="Check the path.")
    assert e.hint == "Check the path."
    assert e.format_message() == "Could not open file 'a.txt': no such file"
    assert click.FileError("a.txt", "denied").hint is None
    assert click.FileError("a.txt").hint is None


def test_ac21_fix_hint_keyword_only():
    assert click.FileError("a.txt", "r", fix_hint="fix").hint == "fix"
    with pytest.raises(TypeError):
        click.FileError("a.txt", "r", "fix")


# 14-17
def test_ac14_color_dim():
    r = _run(
        lambda: click.ClickException("Config not found", hint="Run 'app init' first."),
        color=True,
    )
    assert r.output == (
        "Error: Config not found\n\x1b[2mHint: Run 'app init' first.\x1b[0m\n"
    )


def test_ac15_unstyle_gives_plain():
    r = _run(
        lambda: click.UsageError("x", click.get_current_context(), hint="h"), color=True
    )
    assert "\x1b[2mHint: h\x1b[0m" in r.output
    assert click.unstyle(r.output) == (
        "Usage: cli [OPTIONS]\nTry 'cli --help' for help.\n\nError: x\nHint: h\n"
    )


def test_ac16_color_off_no_ansi():
    r = _run(lambda: click.ClickException("m", hint="h"), color=False)
    assert r.output == "Error: m\nHint: h\n"
    assert "\x1b" not in r.output


def test_ac16_context_color_false_overrides():
    @click.command(context_settings={"color": False})
    def cli():
        raise click.UsageError("x", click.get_current_context(), hint="h")

    r = CliRunner().invoke(cli, [], color=True)
    assert "\x1b" not in r.output
    assert r.output.endswith("Error: x\nHint: h\n")


def test_ac16_non_tty_file_plain():
    assert "\x1b" not in _show(click.ClickException("m", hint="h"))


def test_ac17_runner_default_plain():
    @click.command()
    def cli():
        raise click.ClickException("m", hint="h")

    assert CliRunner().invoke(cli, []).output == "Error: m\nHint: h\n"


# 18
@pytest.mark.parametrize("factory", SUBCLASS_FACTORIES)
def test_ac18_exit_codes(factory):
    kw = {"fix_hint": "h"} if factory is SUBCLASS_FACTORIES[-1] else {"hint": "h"}
    r = _run(lambda: factory(**kw))
    expected = 1 if factory is SUBCLASS_FACTORIES[-1] else 2
    assert r.exit_code == expected
    assert r.output.endswith("Hint: h\n")


def test_ac18_standalone_false_propagates():
    @click.command()
    def cli():
        raise click.ClickException("m", hint="h")

    r = CliRunner().invoke(cli, [], standalone_mode=False)
    assert isinstance(r.exception, click.ClickException)
    assert r.exception.hint == "h"
    assert "Hint" not in r.output


# 22
def test_ac22_subclass_passes_hint():
    class MyErr(click.ClickException):
        def __init__(self, message):
            super().__init__(message, hint="from subclass")

    assert _show(MyErr("boom")) == "Error: boom\nHint: from subclass\n"


def test_ac22_overridden_format_message():
    class MyErr(click.ClickException):
        def format_message(self):
            return "custom"

    assert _show(MyErr("m", hint="h")) == "Error: custom\nHint: h\n"


def test_ac22_legacy_subclass_without_hint():
    class Legacy(click.ClickException):
        def __init__(self, message):
            super().__init__(message)

    e = Legacy("m")
    assert e.hint is None
    assert _show(e) == "Error: m\n"
