# `Context.call_on_success` runs callbacks only when the command finished without error

## Background
`Context.call_on_close` registers cleanup callbacks that run when a context closes, whether the command succeeded or failed. A command that wants to do something only after a successful run has to track success itself. Examples are committing a transaction or writing a cache file. There is currently no supported way to say "run this only if nothing went wrong". Users work around it with flags set at the end of the command body, which breaks when subcommands, `Exit`, or `Abort` are involved.

## User story
As a command author, I want to register callbacks that run only if the invocation completed without error, so that I can commit work on success and still rely on `call_on_close` for unconditional cleanup, without tracking success manually.

## Acceptance criteria

1. `ctx.call_on_success(f)` registers `f` as a success callback on `ctx`. Registering does not call `f`.
2. `f` is called with no arguments. Its return value is ignored.
3. When the context exits normally (the `with ctx:` block, or command invocation through `main`, raises nothing), each registered success callback is called exactly once.
4. Several success callbacks run in LIFO order. The last one registered runs first. Example: registering A, B, C gives the call order C, B, A.
5. All success callbacks run before any `call_on_close` callback and before any resource registered with `with_resource` is exited. Success callbacks run before the close callbacks no matter the order in which the two kinds were registered.
6. Any exception that leaves the context body skips all success callbacks. This covers:
   - `click.ClickException` and its subclasses, such as `UsageError`, `BadParameter` and `MissingParameter`
   - `click.Abort`
   - `click.exceptions.Exit` with a non-zero code
   - `SystemExit` with a non-zero code
   - any other exception, such as `ValueError` or `KeyboardInterrupt`

   The `call_on_close` callbacks still run in every one of these cases, as today.
7. `click.exceptions.Exit` with code 0 counts as success, so the success callbacks run. `SystemExit(0)` and `SystemExit(None)` also count as success. `Exit(n)` and `SystemExit(n)` with any integer `n != 0` count as failure and skip the callbacks. A `SystemExit` whose code is not an integer, such as `SystemExit("msg")`, also counts as failure and skips the callbacks.
8. A command that calls `ctx.exit()` or `ctx.exit(0)` runs its success callbacks. A command that calls `ctx.exit(1)`, `ctx.fail(...)` or `ctx.abort()` does not. `ctx.exit(code)` closes the context early, before the `Exit` exception is raised, so the success callbacks (when the code is 0) run inside the `exit()` call itself and not at the later exit of the enclosing `with` block.
9. If a success callback raises an exception:
   - the exception propagates out of the context exit
   - the success callbacks that have not yet run are skipped
   - all `call_on_close` callbacks and `with_resource` exits still run
   - the exception reaches the caller as if the body had raised it. Under `main` in standalone mode, it is handled like any other exception from the command.
10. Callbacks that already ran before the failing callback stay run. They are not run again.
11. `call_on_success(f)` returns `f` itself, unchanged, so it works as a decorator. A function decorated this way keeps its name, and calling it directly behaves normally.
12. Each context checks only its own outcome. For a group with a subcommand:
    - If the subcommand finishes normally, success callbacks registered on the subcommand context and on the group context both run. The subcommand's run when the subcommand context closes, and the group's when the group context closes.
    - If the subcommand raises or exits non-zero, the subcommand's success callbacks do not run, and the parent's success callbacks do not run either. The exception propagates through the parent context's exit.
    - A failure in the group's own callback does not retroactively affect a subcommand context that has already closed.
13. Success callbacks run at most once. If the context is entered more than once (nested `with ctx:`, or re-entered with `ctx.scope()`), teardown happens only when the outermost exit is reached, and the callbacks run once at that point. After they have run, they are not run again by a later `ctx.close()` or a later exit of the same context.
14. `ctx.close()` called directly, with no exception in flight, counts as a normal completion. It runs the success callbacks first, then the close callbacks, and each at most once.
15. `ctx.scope(cleanup=False)` does not run success callbacks on exit, because it does not close the context. Success callbacks remain registered until the real close.
16. When the context is reused after closing (a new teardown cycle begins), callbacks registered after the previous close are run in the next normal close. Callbacks from an earlier cycle that already ran are not run again.
17. A context with no success callbacks behaves exactly as before. Existing `call_on_close` and `with_resource` semantics, ordering and exception handling are unchanged.
18. `call_on_success` raises no error when called on a context that has already closed. The callback is simply run at the next normal close.
19. A success callback may itself call `ctx.call_on_close(...)`. The close callback it registers runs during the same teardown. A success callback may also call `ctx.call_on_success(...)`. The behaviour of the latter is unspecified, and tests must not depend on it.
20. Every teardown cycle, successful or not, consumes all success callbacks registered before it. Callbacks skipped because of a failure (a body exception, a non-zero exit, or a failing success callback) are discarded and never run on a later close. Only callbacks registered after that teardown can run at a later normal close, as described in AC16 and AC18.

## Public interface
- `click.Context.call_on_success(self, f: Callable[..., Any]) -> Callable[..., Any]`
  - Lives in `click.core.Context`, in the same place and style as `call_on_close`.
  - Parameter `f`: a callable taking no arguments. It has no default and is required.
  - Returns `f`.
  - No new top-level export is needed. It is reachable through the existing `click.Context`.
- No change to the signatures of `call_on_close`, `with_resource`, `close` or `scope`.
- The docs should list the new method next to `call_on_close`, with a `versionadded` note for the next release. The changelog should have an entry.

## Examples

**Commit on success, cleanup always**
```python
import click
from click.testing import CliRunner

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
# r.output == "work\ncommit\nclose\n"; r.exit_code == 0

r = CliRunner().invoke(cli, ["--fail"])
# r.output == "close\nError: boom\n"; r.exit_code == 1
```
For the failing run, the `Error:` line goes to stderr. When stderr is mixed into the output, the order is `close` and then the error line.

**LIFO order and decorator use**
```python
@click.command()
@click.pass_context
def cli(ctx):
    @ctx.call_on_success
    def a():
        click.echo("a")

    @ctx.call_on_success
    def b():
        click.echo("b")

# invoke -> output "b\na\n", exit code 0
```

**Exit codes**
```python
@click.command()
@click.argument("code", type=int)
@click.pass_context
def cli(ctx, code):
    ctx.call_on_success(lambda: click.echo("ok"))
    ctx.exit(code)

# invoke(cli, ["0"]) -> output "ok\n", exit_code 0
# invoke(cli, ["3"]) -> output "",     exit_code 3
```

**Group with subcommand**
```python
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

# invoke(cli, ["sub"])          -> "sub ok\ngroup ok\n", exit 0
# invoke(cli, ["sub", "--fail"]) -> neither line printed; exit_code 1, output "Aborted!\n"
```

**Failing success callback**
```python
@click.command()
@click.pass_context
def cli(ctx):
    ctx.call_on_close(lambda: click.echo("close"))
    ctx.call_on_success(lambda: click.echo("first"))   # registered first, runs last
    def bad():
        raise RuntimeError("x")
    ctx.call_on_success(bad)                           # runs first and raises

# invoke(cli, []) -> "first" is never printed, "close" is printed,
# result.exception is the RuntimeError, exit_code == 1
```

**At most once**
```python
ctx = click.Context(click.Command("x"))
calls = []
ctx.call_on_success(lambda: calls.append(1))
with ctx:
    with ctx:
        pass
ctx.close()
# calls == [1]
```

**Skipped callbacks are discarded**
```python
ctx = click.Context(click.Command("x"))
calls = []
ctx.call_on_success(lambda: calls.append(1))
try:
    with ctx:
        raise ValueError("boom")
except ValueError:
    pass
ctx.close()
# calls == []  (the callback was skipped by the failure and discarded; the later close does not run it)
```

## Out of scope
- A callback registered for failure only, or one that receives the exception or outcome.
- Passing arguments to the callbacks (`*args`, `**kwargs`).
- Changing `call_on_close`, `with_resource` or `close`, other than the interaction described above.
- Any change to how `main` maps exceptions to exit codes or messages.
- Interleaving success callbacks with resources registered through `with_resource`. They always run before the resources exit.
- Async callbacks, thread-safety guarantees, and removing or unregistering a callback.
