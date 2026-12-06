import pytest

import click
from click.exceptions import Exit
from click.testing import CliRunner


def make(ctx_calls=None):
    ctx = click.Context(click.Command("x"))
    return ctx, [] if ctx_calls is None else ctx_calls


def test_ac1_registering_does_not_call():
    ctx, calls = make()
    ctx.call_on_success(lambda: calls.append(1))
    assert calls == []


def test_ac2_no_args_and_return_ignored():
    ctx, calls = make()

    def f(*args, **kwargs):
        calls.append((args, kwargs))
        return 5

    ctx.call_on_success(f)
    with ctx:
        pass
    assert calls == [((), {})]


def test_ac3_runs_once_on_normal_exit():
    ctx, calls = make()
    ctx.call_on_success(lambda: calls.append("a"))
    with ctx:
        assert calls == []
    assert calls == ["a"]


def test_ac4_lifo():
    ctx, calls = make()
    for n in "ABC":
        ctx.call_on_success(lambda n=n: calls.append(n))
    with ctx:
        pass
    assert calls == ["C", "B", "A"]


@pytest.mark.parametrize("close_first", [True, False])
def test_ac5_before_close_and_resources(close_first):
    ctx, calls = make()

    class Res:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            calls.append("res")

    def reg_close():
        ctx.call_on_close(lambda: calls.append("close"))

    if close_first:
        reg_close()
    ctx.with_resource(Res())
    ctx.call_on_success(lambda: calls.append("success"))
    if not close_first:
        reg_close()
    with ctx:
        pass
    assert calls[0] == "success"
    assert sorted(calls[1:]) == ["close", "res"]


@pytest.mark.parametrize(
    "exc",
    [
        click.UsageError("u"),
        click.BadParameter("b"),
        click.ClickException("c"),
        click.Abort(),
        Exit(2),
        SystemExit(3),
        SystemExit("msg"),
        ValueError("v"),
        KeyboardInterrupt(),
    ],
)
def test_ac6_failure_skips_success_but_runs_close(exc):
    ctx, calls = make()
    ctx.call_on_success(lambda: calls.append("success"))
    ctx.call_on_close(lambda: calls.append("close"))
    with pytest.raises(type(exc)):
        with ctx:
            raise exc
    assert calls == ["close"]


@pytest.mark.parametrize("exc", [Exit(0), Exit(), SystemExit(0), SystemExit(None)])
def test_ac7_zero_exit_is_success(exc):
    ctx, calls = make()
    ctx.call_on_success(lambda: calls.append("success"))
    with pytest.raises(type(exc)):
        with ctx:
            raise exc
    assert calls == ["success"]


def _exit_cli(body):
    @click.command()
    @click.pass_context
    def cli(ctx):
        ctx.call_on_success(lambda: click.echo("ok"))
        body(ctx)

    return cli


@pytest.mark.parametrize(
    ("body", "out", "code"),
    [
        (lambda c: c.exit(), "ok\n", 0),
        (lambda c: c.exit(0), "ok\n", 0),
        (lambda c: c.exit(1), "", 1),
        (lambda c: c.fail("x"), "", 2),
        (lambda c: c.abort(), "", 1),
    ],
)
def test_ac8_ctx_exit_fail_abort(body, out, code):
    r = CliRunner().invoke(_exit_cli(body), [])
    assert r.stdout == out
    assert r.exit_code == code


def test_ac9_failing_callback():
    @click.command()
    @click.pass_context
    def cli(ctx):
        ctx.call_on_close(lambda: click.echo("close"))
        ctx.call_on_success(lambda: click.echo("first"))

        def bad():
            raise RuntimeError("x")

        ctx.call_on_success(bad)

    r = CliRunner().invoke(cli, [])
    assert r.output == "close\n"
    assert isinstance(r.exception, RuntimeError)
    assert r.exit_code == 1


def test_ac9_failing_callback_propagates_and_resources_exit():
    ctx, calls = make()

    class Res:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            calls.append("res")

    ctx.with_resource(Res())
    ctx.call_on_close(lambda: calls.append("close"))
    ctx.call_on_success(lambda: calls.append("skipped"))

    def bad():
        raise RuntimeError("x")

    ctx.call_on_success(bad)
    with pytest.raises(RuntimeError):
        with ctx:
            pass
    assert sorted(calls) == ["close", "res"]


def test_ac10_ran_callbacks_not_rerun():
    ctx, calls = make()
    ctx.call_on_success(lambda: calls.append("a"))

    def bad():
        raise RuntimeError("x")

    ctx.call_on_success(bad)
    ctx.call_on_success(lambda: calls.append("c"))
    with pytest.raises(RuntimeError):
        with ctx:
            pass
    assert calls == ["c"]
    ctx.close()
    assert calls == ["c"]


def test_ac11_returns_f_decorator():
    ctx, _ = make()

    @ctx.call_on_success
    def named():
        return 7

    assert named.__name__ == "named"
    assert named() == 7
    assert ctx.call_on_success(named) is named


def _group():
    @click.group()
    @click.pass_context
    def cli(ctx):
        ctx.call_on_success(lambda: click.echo("group ok"))

    @cli.command()
    @click.option("--fail", is_flag=True)
    @click.pass_context
    def sub(ctx, fail):
        ctx.call_on_success(lambda: click.echo("sub ok"))
        if fail:
            raise click.Abort()

    return cli


def test_ac12_group_success():
    r = CliRunner().invoke(_group(), ["sub"])
    assert r.output == "sub ok\ngroup ok\n"
    assert r.exit_code == 0


def test_ac12_group_failure():
    r = CliRunner().invoke(_group(), ["sub", "--fail"])
    assert r.output == "Aborted!\n"
    assert r.exit_code == 1


def test_ac12_parent_failure_does_not_affect_closed_child():
    parent = click.Context(click.Command("p"))
    child = click.Context(click.Command("c"), parent=parent)
    calls = []
    child.call_on_success(lambda: calls.append("child"))

    def bad():
        raise RuntimeError("x")

    parent.call_on_success(bad)
    with pytest.raises(RuntimeError):
        with parent:
            with child:
                pass
    assert calls == ["child"]


def test_ac13_at_most_once():
    ctx, calls = make()
    ctx.call_on_success(lambda: calls.append(1))
    with ctx:
        with ctx:
            pass
        assert calls == []
    assert calls == [1]
    ctx.close()
    with ctx:
        pass
    assert calls == [1]


def test_ac13_scope_reentry():
    ctx, calls = make()
    ctx.call_on_success(lambda: calls.append(1))
    with ctx.scope():
        with ctx.scope():
            pass
        assert calls == []
    assert calls == [1]


def test_ac14_close_runs_success_then_close():
    ctx, calls = make()
    ctx.call_on_close(lambda: calls.append("close"))
    ctx.call_on_success(lambda: calls.append("success"))
    ctx.close()
    assert calls == ["success", "close"]
    ctx.close()
    assert calls == ["success", "close"]


def test_ac15_scope_no_cleanup():
    ctx, calls = make()
    ctx.call_on_success(lambda: calls.append("success"))
    with ctx.scope(cleanup=False):
        pass
    assert calls == []
    ctx.close()
    assert calls == ["success"]


def test_ac16_reuse_after_close():
    ctx, calls = make()
    ctx.call_on_success(lambda: calls.append("one"))
    ctx.close()
    ctx.call_on_success(lambda: calls.append("two"))
    ctx.close()
    assert calls == ["one", "two"]


def test_ac17_close_callbacks_unchanged_lifo():
    ctx, calls = make()
    ctx.call_on_close(lambda: calls.append("close1"))
    ctx.call_on_close(lambda: calls.append("close2"))
    ctx.call_on_success(lambda: calls.append("ok"))
    with ctx:
        pass
    assert calls == ["ok", "close2", "close1"]
    ctx2, calls2 = make()
    ctx2.call_on_close(lambda: calls2.append("close"))
    with pytest.raises(ValueError):
        with ctx2:
            raise ValueError
    assert calls2 == ["close"]


def test_ac18_register_after_close():
    ctx, calls = make()
    ctx.close()
    ctx.call_on_success(lambda: calls.append("late"))
    assert calls == []
    ctx.close()
    assert calls == ["late"]


def test_ac19_success_registers_close():
    ctx, calls = make()
    ctx.call_on_success(
        lambda: ctx.call_on_close(lambda: calls.append("late close"))
    )
    with ctx:
        pass
    assert calls == ["late close"]


def test_example_commit_on_success_and_fail():
    @click.command()
    @click.option("--fail", is_flag=True)
    @click.pass_context
    def cli(ctx, fail):
        ctx.call_on_close(lambda: click.echo("close"))
        ctx.call_on_success(lambda: click.echo("commit"))
        if fail:
            raise click.ClickException("boom")
        click.echo("work")

    r = CliRunner().invoke(cli, [])
    assert r.output == "work\ncommit\nclose\n"
    assert r.exit_code == 0
    r = CliRunner().invoke(cli, ["--fail"])
    assert r.stdout == "close\n"
    assert r.exit_code == 1


def test_example_exit_codes():
    @click.command()
    @click.argument("code", type=int)
    @click.pass_context
    def cli(ctx, code):
        ctx.call_on_success(lambda: click.echo("ok"))
        ctx.exit(code)

    r = CliRunner().invoke(cli, ["0"])
    assert (r.output, r.exit_code) == ("ok\n", 0)
    r = CliRunner().invoke(cli, ["3"])
    assert (r.output, r.exit_code) == ("", 3)
