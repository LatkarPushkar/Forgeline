#!/usr/bin/env python3
"""Forgeline Task Factory (Track 1): turns pallets/click into Harbor feature-development tasks.

Stages (each one a sub-command, `all` runs them in order):

  baseline   clone the repo at the base commit, install it, run its own suite (pytest),
             record every passing test (the regression set)
  propose    an AI product analyst reads the codebase and proposes candidate NEW features;
             the pipeline drops duplicates, anything already upstream, and keeps the most
             different set (by behaviour area, interaction and the module it changes)
  build      per feature, in its own git worktree, Forgeline's own agents run:
               story-writer -> instruction.md (requirements + public interface, no solution)
               developer    -> implementation in src/ + new tests in one new test file
               reviewer     -> test audit (every test traces to a requirement, can fail),
                               one fix round on CHANGES_REQUESTED
  validate   deterministic gate, N independent runs: the new tests fail on the base commit,
             pass with the solution, every regression test passes in both states, the
             patch touches src/ only, and the instruction leaks no solution line
  export     writes the Harbor 0.25 task package (instruction.md, task.toml, environment/,
             solution/, tests/ with fail_to_pass.json + pass_to_pass.json)
  harbor     runs `harbor run -a nop` (expect 0.0) and `-a oracle` (expect 1.0) per task
  mutate     mutation testing: breaks the reference solution line by line and proves the
             feature tests catch it
  report     evidence report (REPORT.md + results.json)

Usage:  python pipeline/forgeline_tf.py all --count 5
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import textwrap
import time
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT / "work"
OUT = Path(os.environ.get("FORGELINE_OUT") or ROOT / "out").resolve()  # FORGELINE_OUT: a separate run (e.g. a demo)
RUNS = OUT / "runs"
TASKS = OUT / "tasks"
AGENTS = ROOT / ".claude" / "agents"
TEMPLATES = Path(__file__).resolve().parent / "templates"

REPO_URL = "https://github.com/pallets/click.git"
REPO_NAME = "pallets/click"
BASE_REF = "8.5.1"  # a release tag: stable, its suite passes
LICENSE = "BSD-3-Clause"
CHECKOUT = WORK / "click"
VENV = WORK / "venv-click"
IS_WIN = os.name == "nt"
PY = VENV / ("Scripts/python.exe" if IS_WIN else "bin/python")

MODELS = {"proposer": "opus", "story-writer": "sonnet", "developer": "sonnet", "reviewer": "opus"}
VALIDATION_RUNS = 3
MIN_F2P = 3


# ---------------------------------------------------------------- helpers

def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def run(cmd, cwd=None, env=None, timeout=1800, input=None, check=False):
    r = subprocess.run(cmd, cwd=cwd, env=env, input=input, capture_output=True, text=True,
                       encoding="utf-8", errors="replace", timeout=timeout)
    if check and r.returncode != 0:
        raise RuntimeError(f"{' '.join(map(str, cmd))} failed ({r.returncode}):\n{r.stdout[-2000:]}\n{r.stderr[-2000:]}")
    return r


def git(*args, cwd=CHECKOUT, check=True):
    return run(["git", "-c", "core.autocrlf=false", *args], cwd=cwd, check=check)


def read_json(p: Path, default=None):
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else default


def write_json(p: Path, data) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8", newline="\n")


def write_text(p: Path, text: str) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text, encoding="utf-8", newline="\n")


def state() -> dict:
    return read_json(OUT / "state.json", {})


def save_state(s: dict) -> None:
    write_json(OUT / "state.json", s)


def builds() -> dict:
    """Per-feature results live in out/runs/<id>/build.json, so features can build in parallel processes."""
    if not RUNS.exists():
        return {}
    return {d.name: read_json(d / "build.json") for d in sorted(RUNS.iterdir()) if (d / "build.json").exists()}


def update_build(fid: str, **kw) -> dict:
    b = read_json(RUNS / fid / "build.json", {})
    b.update(kw)
    write_json(RUNS / fid / "build.json", b)
    return b


def claude_bin() -> list[str]:
    if os.environ.get("FORGELINE_CLAUDE"):
        return [os.environ["FORGELINE_CLAUDE"]]
    exe = shutil.which("claude")
    if not exe:
        raise SystemExit("Claude Code CLI not found on PATH (npm install -g @anthropic-ai/claude-code)")
    return [exe]


def agent(name: str, prompt: str, cwd: Path, tools: list[str], model: str | None = None,
          budget: float = 4.0, timeout: int = 1800, logdir: Path | None = None) -> dict:
    """Runs one of Forgeline's agents headless (Claude Code CLI); its .claude/agents file joins the system prompt."""
    args = [*claude_bin(), "-p", "--model", model or MODELS.get(name, "sonnet"), "--output-format", "json",
            "--no-session-persistence", "--permission-mode", "acceptEdits", "--max-budget-usd", str(budget),
            "--allowedTools", ",".join(tools), "--disallowedTools", "WebFetch,WebSearch,Task"]
    agent_file = AGENTS / f"{name}.md"
    if agent_file.exists():
        args[1:1] = ["--append-system-prompt-file", str(agent_file)]
    t0 = time.time()
    r = run(args, cwd=cwd, input=prompt, timeout=timeout)
    try:
        res = json.loads(r.stdout)
    except json.JSONDecodeError:
        res = {"is_error": True, "result": (r.stdout or r.stderr)[-1500:]}
    res["_agent"], res["_model"], res["_seconds"] = name, model or MODELS.get(name, "sonnet"), round(time.time() - t0)
    if logdir:
        n = len(list(logdir.glob("*.json"))) + 1
        write_json(logdir / f"{n:02d}-{name}.json", {"prompt": prompt, **res})
    if res.get("is_error"):
        raise RuntimeError(f"agent {name} failed: {str(res.get('result'))[:500]}")
    return res


def extract_json(text: str):
    m = re.search(r"```json\s*(.*?)```", text, re.S)
    raw = m.group(1) if m else text
    starts = [i for i in (raw.find("["), raw.find("{")) if i >= 0]
    return json.JSONDecoder().raw_decode(raw[min(starts):].strip())[0]


# ---------------------------------------------------------------- test runner (the repo's own: pytest)

def pytest_env(src: Path) -> dict:
    env = dict(os.environ)
    env["PYTHONPATH"] = str(src)  # the checkout's own src/ wins over the editable install
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    return env


def run_suite(repo: Path, junit: Path, tests: list[str] | None = None) -> dict[str, str]:
    """Runs pytest and returns {nodeid: passed|failed|skipped}. Node ids are SWE-bench style."""
    junit.parent.mkdir(parents=True, exist_ok=True)
    cmd = [str(PY), "-m", "pytest", "-p", "no:cacheprovider", "-q", "--continue-on-collection-errors", "-o", "junit_family=xunit1",
           f"--junitxml={junit}", *(tests or [])]
    run(cmd, cwd=repo, env=pytest_env(repo / "src"), timeout=1800)
    return parse_junit(junit)


def parse_junit(junit: Path) -> dict[str, str]:
    if not junit.exists():
        return {}
    out: dict[str, str] = {}
    for tc in ET.parse(junit).getroot().iter("testcase"):
        file = (tc.get("file") or "").replace("\\", "/")
        cls, name = tc.get("classname") or "", tc.get("name") or ""
        module = file[:-3].replace("/", ".") if file.endswith(".py") else ""
        parts = [file] if file else [cls]
        if module and cls.startswith(module + "."):
            parts.append(cls[len(module) + 1:])
        nodeid = "::".join(parts + [name])
        kids = {c.tag for c in tc}
        status = "failed" if kids & {"failure", "error"} else "skipped" if "skipped" in kids else "passed"
        out[nodeid] = status
    return out


# ---------------------------------------------------------------- stage: baseline

def cmd_baseline(a) -> None:
    WORK.mkdir(parents=True, exist_ok=True)
    if not CHECKOUT.exists():
        log(f"cloning {REPO_URL}")
        run(["git", "-c", "core.autocrlf=false", "clone", "-q", REPO_URL, str(CHECKOUT)], check=True)
    git("fetch", "-q", "--tags", "origin")
    commit = git("rev-parse", f"{BASE_REF}^{{commit}}").stdout.strip()
    git("checkout", "-q", "-f", "--detach", commit)
    git("clean", "-q", "-fdx")
    if not PY.exists():
        log("creating the test virtualenv")
        run([sys.executable, "-m", "venv", str(VENV)], check=True)
    run([str(PY), "-m", "pip", "install", "-q", "-e", str(CHECKOUT), "pytest==8.4.1"], check=True, timeout=1800)
    log(f"running the base suite at {BASE_REF} ({commit})")
    res = run_suite(CHECKOUT, OUT / "baseline" / "junit.xml")
    failed = sorted(k for k, v in res.items() if v == "failed")
    passed = sorted(k for k, v in res.items() if v == "passed")
    upstream_head = git("rev-parse", "origin/main").stdout.strip()
    s = state()
    s["baseline"] = {"repo": REPO_NAME, "url": REPO_URL, "ref": BASE_REF, "commit": commit, "license": LICENSE,
                     "passed": len(passed), "failed": len(failed),
                     "skipped": sum(v == "skipped" for v in res.values()),
                     "upstream_main_checked": upstream_head, "at": time.strftime("%Y-%m-%dT%H:%M:%S")}
    save_state(s)
    write_json(OUT / "baseline" / "passing_tests.json", passed)
    log(f"baseline: {len(passed)} passed, {len(failed)} failed")
    if failed:
        raise SystemExit(f"the base commit does not pass its own suite: {failed[:5]}")


# ---------------------------------------------------------------- stage: propose

AREAS = ["options & arguments", "parameter types & validation", "help & formatting", "prompts & confirmation",
         "output & styling", "testing utilities (CliRunner)", "shell completion", "context & invocation",
         "environment variables & defaults", "commands & groups", "file & path handling", "exceptions & exit codes"]


def cmd_propose(a) -> None:
    s = state()
    base = s["baseline"]
    upstream_log = git("log", "--format=%h %s", f"{base['commit']}..origin/main").stdout
    unreleased = git("show", "origin/main:CHANGES.md").stdout.split("## Version", 2)[1][:4000]
    n = max(a.count * 2, 8)
    prompt = textwrap.dedent(f"""
    You are the product analyst of a coding-task factory. The repository in your working directory is
    {REPO_NAME} (a Python toolkit for command-line interfaces) checked out at release {base['ref']}
    (commit {base['commit']}). Read the code (src/click/) and the tests (tests/) first.

    Propose {n} NEW features a real Click maintainer could accept: each one adds behaviour or changes
    existing behaviour in a way a user would notice. Rules:
    - NO bug fixes, NO refactors, NO documentation-only or typing-only changes, NO security exploits.
    - Each must be implementable in roughly 30 to 150 lines of library code in src/click/ and fully
      testable offline with pytest and click.testing.CliRunner (no network, no real terminal, no OS-specific behaviour).
    - It must NOT already exist at this commit, and must NOT be something upstream already did after it.
      Upstream main since this release (do not propose these or anything overlapping):
    ---
    {upstream_log}
    Unreleased changelog on main:
    {unreleased}
    ---
    - The {n} features must be substantively different from each other: different behaviour, rules or
      interactions, ideally different modules. Renaming or rewording another candidate does not count.
      Spread them over these areas: {', '.join(AREAS)}.
    - Keep the public API in Click's style (keyword arguments on decorators/classes, new functions in click/).

    Reply with ONLY a JSON array, one object per feature:
    {{"id": "kebab-case-id", "title": "...", "area": "<one of the areas>", "interaction": "decorator kwarg | new function | new param type | CLI behaviour | testing API | env var | ...",
      "module": "src/click/<main file>", "summary": "2-4 sentences: what a user can do after this that they cannot today",
      "rules": ["the concrete behaviour rules, edge cases and errors"], "why_realistic": "...", "not_upstream_because": "..."}}
    """).strip()
    log(f"asking the proposer ({MODELS['proposer']}) for {n} candidates")
    res = agent("proposer", prompt, CHECKOUT, ["Read", "Glob", "Grep"], logdir=RUNS / "_propose", budget=3)
    cands = extract_json(res["result"])
    picked = select_diverse(cands, a.count + a.spare)
    s["proposal"] = {"candidates": cands, "selected": [c["id"] for c in picked],
                     "cost_usd": res.get("total_cost_usd"), "model": MODELS["proposer"]}
    save_state(s)
    for c in cands:
        log(f"  {'*' if c in picked else ' '} {c['id']:<36} {c['area']:<32} {c['module']}")


def select_diverse(cands: list[dict], k: int) -> list[dict]:
    """Greedy pick: a new area beats a new module beats a new interaction; ties keep the proposer's order."""
    seen_ids, pool = set(), []
    for c in cands:
        if c.get("id") and c["id"] not in seen_ids and c.get("summary"):
            seen_ids.add(c["id"])
            pool.append(c)
    picked: list[dict] = []
    while pool and len(picked) < k:
        def score(c):
            return ((c["area"] not in {p["area"] for p in picked}) * 4
                    + (c["module"] not in {p["module"] for p in picked}) * 2
                    + (c["interaction"] not in {p["interaction"] for p in picked}))
        best = max(pool, key=score)
        picked.append(best)
        pool.remove(best)
    return picked


# ---------------------------------------------------------------- stage: build (Forgeline's agents)

def feature_by_id(fid: str) -> dict:
    for c in state()["proposal"]["candidates"]:
        if c["id"] == fid:
            return c
    raise SystemExit(f"unknown feature {fid}")


def test_file_for(fid: str) -> str:
    return f"tests/test_feature_{fid.replace('-', '_')}.py"


def worktree(fid: str) -> Path:
    return RUNS / fid / "repo"


def normalize_eol(wt: Path, extra: list[str]) -> None:
    """Agents on Windows may save files with CRLF; the repo uses LF. Normalise before diffing so the
    solution patch shows only the real change (otherwise every line of an edited file looks rewritten)."""
    names = git("diff", "--name-only", "--", "src", cwd=wt).stdout.split() + git(
        "ls-files", "--others", "--exclude-standard", "--", "src", cwd=wt).stdout.split() + extra
    for n in names:
        p = wt / n
        if p.is_file():
            data = p.read_bytes()
            if b"\r\n" in data:
                p.write_bytes(data.replace(b"\r\n", b"\n"))


def solution_diff(wt: Path) -> str:
    git("add", "-N", "--", "src", cwd=wt)  # include new files in the diff
    r = subprocess.run(["git", "-c", "core.autocrlf=false", "diff", "--binary", "--", "src"], cwd=wt,
                       capture_output=True)
    return r.stdout.decode("utf-8")


def cmd_build(a) -> None:
    ids = a.ids or state()["proposal"]["selected"]
    for fid in ids:
        try:
            build_one(fid)
        except Exception as e:  # one failed feature never stops the others
            log(f"[{fid}] build failed: {e}")
            update_build(fid, status="failed", error=str(e)[:800])


def build_one(fid: str) -> None:
    f = feature_by_id(fid)
    base = state()["baseline"]
    rundir, wt = RUNS / fid, worktree(fid)
    logs = rundir / "agents"
    if wt.exists():
        git("worktree", "remove", "--force", str(wt), check=False)
        shutil.rmtree(wt, ignore_errors=True)
    shutil.rmtree(logs, ignore_errors=True)
    git("worktree", "prune", check=False)
    git("worktree", "add", "-q", "--detach", str(wt), base["commit"])
    tfile = test_file_for(fid)
    test_cmd = (f'PYTHONPATH=src "{PY.as_posix()}" -m pytest -p no:cacheprovider -q' if IS_WIN
                else f'PYTHONPATH=src {PY} -m pytest -p no:cacheprovider -q')
    usage = []

    # 1. story-writer: the requirement document the solver will read
    log(f"[{fid}] story-writer writing the requirements")
    sw = agent("story-writer", textwrap.dedent(f"""
    TASK-FACTORY MODE (not a factory run: no Jira, no Confluence, no files to write).
    The repository in your working directory is {REPO_NAME} at release {base['ref']}. A developer will
    implement the feature below; another engineer must be able to build it from your document alone.

    FEATURE: {json.dumps(f, indent=2)}

    Read the relevant code first. Then write the requirement document as Markdown, in this order:
    # <title>
    ## Background            (what users cannot do today, 2-4 sentences)
    ## User story            (As a ... I want ... so that ...)
    ## Acceptance criteria   (numbered, each one observable and testable: inputs -> exact outputs,
                              messages, exit codes, exceptions; include edge cases and errors)
    ## Public interface      (exact names, parameters with types and defaults, where it lives
                              (module / class), how it is exported (e.g. `click.<name>`))
    ## Examples              (small CLI programs and the exact output, using click.testing.CliRunner semantics)
    ## Out of scope
    Rules: describe behaviour, never implementation (no code for the body, no private helper names);
    every rule the tests could check must be stated; keep existing behaviour unchanged unless a criterion
    says otherwise. Reply with ONLY the Markdown document.
    """).strip(), wt, ["Read", "Glob", "Grep"], logdir=logs, budget=2)
    instruction = sw["result"].strip()
    instruction = re.sub(r"^```(?:markdown|md)?\s*|\s*```$", "", instruction)
    write_text(rundir / "instruction.md", instruction + "\n")
    usage.append(sw)

    # 2. developer: reference implementation + the hidden feature tests
    dev_prompt = textwrap.dedent(f"""
    TASK-FACTORY MODE (not a factory run: no Jira, no git commits, no pushes, no deploys).
    You are implementing a NEW feature in {REPO_NAME} (working directory, release {base['ref']}).
    The requirement document is below; it is the contract.

    {instruction}

    Do exactly this:
    1. Implement the feature in src/click/ only (export new public names from src/click/__init__.py if
       the document says `click.<name>`). Keep every existing behaviour and public signature working.
    2. Write the feature tests in ONE new file: {tfile}. Use pytest and click.testing.CliRunner.
       - One or more tests per acceptance criterion, named after it; assert exact outputs/values/exit codes.
       - Test only behaviour the document states. No network, no sleeps, no OS-specific paths.
       - Every test must FAIL on the code as it was before your change (no tautologies, no tests that
         only check that something exists while passing today).
       - Do not edit any existing test file. Warnings are errors in this suite (filterwarnings=error).
    3. Run the whole suite and fix everything until it is green:  {test_cmd}
    4. Reply with a short summary: files changed, tests written (count), suite result.
    """).strip()
    log(f"[{fid}] developer implementing + writing tests")
    usage.append(agent("developer", dev_prompt, wt, ["Read", "Edit", "Write", "Glob", "Grep", "Bash"],
                       logdir=logs, budget=6, timeout=2400))

    # 3. reviewer: adversarial test audit, one fix round
    verdict = None
    for rnd in (1, 2):
        diff = git("diff", "--", "src", cwd=wt).stdout
        tests_text = (wt / tfile).read_text(encoding="utf-8") if (wt / tfile).exists() else "(missing)"
        log(f"[{fid}] reviewer test audit, round {rnd}")
        rv = agent("reviewer", textwrap.dedent(f"""
        MODE: TEST AUDIT (task-factory mode: no Jira, no PR, no git writes; review the text below).
        A coding task is being built for evaluating AI coding agents. The solver reads ONLY the
        requirement document; the hidden tests then grade its work. Review-to-refute:
        - Does every test trace to a stated acceptance criterion or the public interface? A test that
          checks behaviour the document never states makes the task unfair -> CHANGES_REQUESTED.
        - Can every test fail? Would each one fail on the pre-change code? Tautologies -> CHANGES_REQUESTED.
        - Does the document give enough interface detail (names, signatures, messages) to pass the tests?
        - Is the implementation a plausible, correct reference (no hard-coded test answers)?

        REQUIREMENT DOCUMENT:
        {instruction}

        IMPLEMENTATION DIFF (src/):
        {diff[:30000]}

        HIDDEN TESTS ({tfile}):
        {tests_text[:30000]}

        Reply with ONLY JSON: {{"verdict": "APPROVED" | "CHANGES_REQUESTED",
          "test_issues": ["..."], "document_issues": ["missing or ambiguous rules the tests rely on"]}}
        """).strip(), wt, ["Read", "Glob", "Grep"], logdir=logs, budget=3)
        usage.append(rv)
        verdict = extract_json(rv["result"])
        if verdict.get("verdict") == "APPROVED" or rnd == 2:
            break
        if verdict.get("document_issues"):
            log(f"[{fid}] story-writer amending the document")
            sw2 = agent("story-writer", textwrap.dedent(f"""
            TASK-FACTORY MODE. Amend this requirement document so it states every rule listed under ISSUES
            (keep everything else; behaviour only, no implementation). Reply with ONLY the full Markdown document.
            ISSUES: {json.dumps(verdict['document_issues'], indent=2)}
            DOCUMENT:
            {instruction}
            """).strip(), wt, ["Read", "Glob", "Grep"], logdir=logs, budget=2)
            instruction = re.sub(r"^```(?:markdown|md)?\s*|\s*```$", "", sw2["result"].strip())
            write_text(rundir / "instruction.md", instruction + "\n")
            usage.append(sw2)
        if verdict.get("test_issues") or verdict.get("document_issues"):
            log(f"[{fid}] developer fix round")
            usage.append(agent("developer", textwrap.dedent(f"""
            TASK-FACTORY MODE. The reviewer requested changes to your feature work in this working directory.
            Fix them (tests in {tfile}, implementation in src/click/ only), keep the suite green
            ({test_cmd}), then reply with a short summary.
            REVIEWER: {json.dumps(verdict, indent=2)}
            CURRENT REQUIREMENT DOCUMENT (the contract):
            {instruction}
            """).strip(), wt, ["Read", "Edit", "Write", "Glob", "Grep", "Bash"], logdir=logs, budget=4, timeout=2400))

    # collect the artifacts
    normalize_eol(wt, [tfile])
    solution = solution_diff(wt)
    if not solution.strip():
        raise RuntimeError("the developer changed nothing under src/")
    if not (wt / tfile).exists():
        raise RuntimeError(f"the developer wrote no {tfile}")
    write_text(rundir / "solution.patch", solution)
    shutil.copyfile(wt / tfile, rundir / Path(tfile).name)
    other = [l for l in git("status", "--porcelain", cwd=wt).stdout.splitlines()
             if not l[3:].startswith("src/") and l[3:].strip() != tfile]
    b = update_build(fid, **{
        "status": "built", "review": verdict, "test_file": tfile, "ignored_changes": other,
        "agents": [{"agent": u["_agent"], "model": u["_model"], "cost_usd": u.get("total_cost_usd"),
                    "turns": u.get("num_turns"), "seconds": u["_seconds"]} for u in usage],
        "cost_usd": round(sum(u.get("total_cost_usd") or 0 for u in usage), 3)})
    log(f"[{fid}] built (review: {verdict.get('verdict')}, ${b['cost_usd']})")


# ---------------------------------------------------------------- stage: validate

def reset_checkout(commit: str) -> None:
    git("checkout", "-q", "-f", "--detach", commit)
    git("clean", "-q", "-fdx", "-e", "!*.egg-info")


def apply_patch(patch: Path) -> None:
    git("apply", "--whitespace=nowarn", str(patch))


def cmd_validate(a) -> None:
    s = state()
    ids = a.ids or [k for k, v in builds().items() if v.get("status") in ("built", "valid", "invalid")]
    for fid in ids:
        validate_one(fid, a.runs)


IMAGE = "forgeline-click-env"


def docker_ok() -> bool:
    if os.environ.get("FORGELINE_VALIDATE") == "native":
        return False
    try:
        return run(["docker", "version", "--format", "{{.Server.Version}}"], timeout=60).returncode == 0
    except Exception:
        return False


def ensure_image(commit: str) -> str:
    """The task environment image (the same Dockerfile Harbor builds), built once per base commit."""
    tag = f"{IMAGE}:{commit[:12]}"
    if run(["docker", "image", "inspect", tag], timeout=60).returncode == 0:
        return tag
    ctx = OUT / "docker-context"
    write_text(ctx / "Dockerfile", (TEMPLATES / "Dockerfile").read_text(encoding="utf-8").replace("__BASE_COMMIT__", commit))
    log(f"building the task environment image {tag}")
    run(["docker", "build", "-q", "-t", tag, str(ctx)], timeout=3600, check=True)
    return tag


def docker_suite(image: str, rundir: Path, test_file: str | None, solution: bool, name: str) -> dict[str, str]:
    """Runs the whole suite inside the task environment, offline, exactly as the Harbor verifier does."""
    (rundir / "validation").mkdir(parents=True, exist_ok=True)
    steps = ["cd /app"]
    if solution:
        steps.append("git apply --whitespace=nowarn /task/solution.patch")
    if test_file:
        steps.append(f"cp /task/{Path(test_file).name} {test_file}")
    steps.append("python -m pytest -p no:cacheprovider -q --continue-on-collection-errors -o junit_family=xunit1 "
                 f"--junitxml=/task/validation/{name}.xml > /task/validation/{name}.log 2>&1; true")
    run(["docker", "run", "--rm", "--network", "none", "-v", f"{rundir.resolve()}:/task", image,
         "bash", "-c", " && ".join(steps)], timeout=1800)
    return parse_junit(rundir / "validation" / f"{name}.xml")


def is_interface_line(line: str) -> bool:
    """Public-interface lines (signatures, parameters, annotations, exports) may appear in the instruction."""
    return bool(re.match(r"^(def |class |async def |@|\"\"\"|#|import |from |__all__|\)|\*)", line)
                or re.search(r"\bself\b\s*[,)]", line)
                or re.match(r"^\*{0,2}\w+\s*:\s*[^=]+(=[^=].*)?[,):]?$", line)
                or re.match(r"^[\w.]+(\s*,\s*[\w.]+)*\s*,?$", line))


def validate_one(fid: str, runs: int) -> dict:
    s = state()
    base = s["baseline"]
    rundir = RUNS / fid
    b = builds()[fid]
    tname = Path(b["test_file"]).name
    reasons, runs_out = [], []
    use_docker = docker_ok()
    image = ensure_image(base["commit"]) if use_docker else None
    shutil.rmtree(rundir / "validation", ignore_errors=True)
    for i in range(1, runs + 1):
        if use_docker:
            before = docker_suite(image, rundir, b["test_file"], False, f"run{i}-base")
            after = docker_suite(image, rundir, b["test_file"], True, f"run{i}-oracle")
        else:
            reset_checkout(base["commit"])
            shutil.copyfile(rundir / tname, CHECKOUT / b["test_file"])
            before = run_suite(CHECKOUT, rundir / "validation" / f"run{i}-base.xml")
            reset_checkout(base["commit"])
            apply_patch(rundir / "solution.patch")
            shutil.copyfile(rundir / tname, CHECKOUT / b["test_file"])
            after = run_suite(CHECKOUT, rundir / "validation" / f"run{i}-oracle.xml")
        runs_out.append((before, after))
    if not use_docker:
        reset_checkout(base["commit"])

    tf = b["test_file"]
    new = lambda d: {k: v for k, v in d.items() if k.startswith(tf + "::")}
    old = lambda d: {k: v for k, v in d.items() if not k.startswith(tf)}
    f2p_of = lambda bef, aft: sorted(k for k, v in new(aft).items() if v == "passed" and new(bef).get(k) != "passed")
    before0, after0 = runs_out[0]
    f2p = f2p_of(before0, after0)
    # feature tests that already pass before the change are kept, as regression tests (they never count as feature tests)
    moved = sorted(k for k, v in new(before0).items() if v == "passed")
    p2p = sorted(k for k, v in old(before0).items() if v == "passed") + moved
    for i, (bef, aft) in enumerate(runs_out, 1):
        if not new(aft):
            reasons.append(f"run {i}: the feature tests did not run with the solution applied")
        if f2p_of(bef, aft) != f2p:
            reasons.append(f"run {i}: FAIL_TO_PASS set differs from run 1 (flaky)")
        broken = [k for k in p2p if bef.get(k) != "passed" or aft.get(k) != "passed"]
        if broken:
            reasons.append(f"run {i}: regression tests not passing in both states: {broken[:5]}")
        still_failing = [k for k, v in new(aft).items() if v != "passed"]
        if still_failing:
            reasons.append(f"run {i}: feature tests failing with the solution: {still_failing[:5]}")
    if len(f2p) < MIN_F2P:
        reasons.append(f"only {len(f2p)} FAIL_TO_PASS tests (need >= {MIN_F2P})")
    patch_text = (rundir / "solution.patch").read_text(encoding="utf-8")
    touched = re.findall(r"^diff --git a/(\S+)", patch_text, re.M)
    if any(not t.startswith("src/") for t in touched):
        reasons.append(f"solution touches files outside src/: {touched}")
    instruction = (rundir / "instruction.md").read_text(encoding="utf-8")
    leaks = [l[1:].strip() for l in patch_text.splitlines()
             if l.startswith("+") and not l.startswith("+++") and len(l[1:].strip()) >= 30
             and not is_interface_line(l[1:].strip()) and l[1:].strip() in instruction]
    if leaks:
        reasons.append(f"instruction contains solution lines: {leaks[:3]}")
    result = {"status": "valid" if not reasons else "invalid", "runs": runs, "fail_to_pass": f2p,
              "pass_to_pass": p2p, "feature_tests_moved_to_pass_to_pass": moved, "reasons": reasons, "files": touched,
              "environment": f"docker {image}" if use_docker else "native",
              "solution_lines": sum(1 for l in patch_text.splitlines() if l.startswith("+") and not l.startswith("+++"))}
    write_json(rundir / "validation.json", result)
    update_build(fid, status=result["status"], f2p=len(f2p), p2p=len(p2p), reasons=reasons)
    log(f"[{fid}] {result['status'].upper()}  f2p={len(f2p)} p2p={len(p2p)} runs={runs}"
        + ("" if not reasons else f"  - {reasons[0][:200]}"))
    return result


# ---------------------------------------------------------------- stage: repair (one automatic round)

def cmd_repair(a) -> None:
    ids = a.ids or [k for k, v in builds().items() if v.get("status") == "invalid"
                    and any(("regression" in r or "failing with the solution" in r) for r in v.get("reasons", []))]
    for fid in ids:
        try:
            repair_one(fid)
            validate_one(fid, a.runs)
        except Exception as e:
            log(f"[{fid}] repair failed: {e}")


def repair_one(fid: str) -> None:
    b = builds()[fid]
    rundir, wt = RUNS / fid, worktree(fid)
    v = read_json(rundir / "validation.json")
    tfile = b["test_file"]
    test_cmd = (f'PYTHONPATH=src "{PY.as_posix()}" -m pytest -p no:cacheprovider -q' if IS_WIN
                else f'PYTHONPATH=src {PY} -m pytest -p no:cacheprovider -q')
    instruction = (rundir / "instruction.md").read_text(encoding="utf-8")
    log(f"[{fid}] developer repair round (gate failures)")
    res = agent("developer", textwrap.dedent(f"""
    TASK-FACTORY MODE (no Jira, no git commits). Your feature work in this working directory FAILED the
    deterministic validation gate, which runs the repository's whole suite in a clean Linux container:

    {json.dumps(v['reasons'], indent=2)}

    The existing tests are the regression contract: they must pass unchanged. Do NOT edit any existing test
    file (edits outside src/click/ and {tfile} are discarded). Change the implementation in src/click/ (and
    {tfile} if a feature test is wrong) so that every existing test passes and every feature test still
    passes - for example keep existing outputs such as `to_info_dict()` exactly as they were unless the
    requirement document explicitly changes them. Run the whole suite: {test_cmd}
    Then reply with a short summary.

    REQUIREMENT DOCUMENT (the contract):
    {instruction}
    """).strip(), wt, ["Read", "Edit", "Write", "Glob", "Grep", "Bash"], logdir=rundir / "agents", budget=4, timeout=2400)
    normalize_eol(wt, [tfile])
    solution = solution_diff(wt)
    write_text(rundir / "solution.patch", solution)
    shutil.copyfile(wt / tfile, rundir / Path(tfile).name)
    update_build(fid, status="built", repaired=True,
                 cost_usd=round((b.get("cost_usd") or 0) + (res.get("total_cost_usd") or 0), 3),
                 agents=b.get("agents", []) + [{"agent": "developer", "model": res["_model"], "cost_usd": res.get("total_cost_usd"),
                                                "turns": res.get("num_turns"), "seconds": res["_seconds"], "round": "repair"}])


# ---------------------------------------------------------------- stage: export (Harbor 0.25 package)

def task_id(fid: str) -> str:
    return f"click-feature-{fid}"


def cmd_export(a) -> None:
    s = state()
    ids = a.ids or [k for k, v in builds().items() if v.get("status") == "valid"]
    for fid in ids:
        export_one(fid)


def export_one(fid: str) -> Path:
    s = state()
    base, f, b = s["baseline"], feature_by_id(fid), builds()[fid]
    v = read_json(RUNS / fid / "validation.json")
    tdir = TASKS / task_id(fid)
    shutil.rmtree(tdir, ignore_errors=True)
    tname = Path(b["test_file"]).name
    write_text(tdir / "instruction.md", (RUNS / fid / "instruction.md").read_text(encoding="utf-8"))
    dockerfile = (TEMPLATES / "Dockerfile").read_text(encoding="utf-8").replace("__BASE_COMMIT__", base["commit"])
    write_text(tdir / "environment" / "Dockerfile", dockerfile)
    (tdir / "solution").mkdir(parents=True, exist_ok=True)
    shutil.copyfile(RUNS / fid / "solution.patch", tdir / "solution" / "solution.patch")
    write_text(tdir / "solution" / "solve.sh", (TEMPLATES / "solve.sh").read_text(encoding="utf-8"))
    write_text(tdir / "tests" / "test.sh", (TEMPLATES / "test.sh").read_text(encoding="utf-8")
               .replace("__BASE_COMMIT__", base["commit"]).replace("__TEST_FILE__", b["test_file"]))
    write_text(tdir / "tests" / "grade.py", (TEMPLATES / "grade.py").read_text(encoding="utf-8"))
    (tdir / "tests" / "feature").mkdir(parents=True, exist_ok=True)
    shutil.copyfile(RUNS / fid / tname, tdir / "tests" / "feature" / tname)
    write_json(tdir / "tests" / "fail_to_pass.json", v["fail_to_pass"])
    write_json(tdir / "tests" / "pass_to_pass.json", v["pass_to_pass"])
    desc = f["summary"].replace('"', "'").replace("\n", " ")
    toml = textwrap.dedent(f"""\
    schema_version = "1.4"
    artifacts = []

    [task]
    name = "forgeline/{task_id(fid)}"
    version = "1.0.0"
    description = "{desc}"
    authors = [{{ name = "Forgeline Task Factory" }}]
    keywords = ["click", "python", "feature", "{f['area'].split(' ')[0]}"]

    [metadata]
    repo = "{REPO_NAME}"
    repo_url = "{REPO_URL.removesuffix('.git')}"
    base_commit = "{base['commit']}"
    base_ref = "{base['ref']}"
    license = "{LICENSE}"
    language = "python"
    test_runner = "pytest"
    task_type = "feature"
    feature_area = "{f['area']}"
    interaction = "{f['interaction']}"
    fail_to_pass_count = {len(v['fail_to_pass'])}
    pass_to_pass_count = {len(v['pass_to_pass'])}
    generator = "forgeline-task-factory"
    upstream_main_checked = "{base['upstream_main_checked']}"

    [verifier]
    timeout_sec = 900.0
    environment_mode = "shared"
    collect = []

    [verifier.env]

    [agent]
    timeout_sec = 3600.0

    [environment]
    network_mode = "public"
    build_timeout_sec = 1200.0
    os = "linux"
    mcp_servers = []

    [environment.env]

    [solution.env]
    """)
    write_text(tdir / "task.toml", toml)
    write_text(tdir / "README.md", f"# {f['title']}\n\nForgeline task on {REPO_NAME} at `{base['commit']}` ({base['ref']}).\n"
               f"Area: {f['area']} - interaction: {f['interaction']} - FAIL_TO_PASS {len(v['fail_to_pass'])}, "
               f"PASS_TO_PASS {len(v['pass_to_pass'])}.\n")
    log(f"[{fid}] exported {tdir.relative_to(ROOT)}")
    return tdir


# ---------------------------------------------------------------- stage: harbor (nop + oracle)

def harbor_cmd() -> list[str]:
    exe = shutil.which("harbor")
    if exe and not IS_WIN:
        return [exe]
    hb_py = Path(__file__).resolve().parent / "hb.py"
    venv_py = ROOT / ".venv" / ("Scripts/python.exe" if IS_WIN else "bin/python")
    return [str(venv_py if venv_py.exists() else sys.executable), str(hb_py)]


def read_reward(job_dir: Path):
    for p in job_dir.rglob("reward.txt"):
        try:
            return float(p.read_text().strip())
        except ValueError:
            return None
    for p in job_dir.rglob("result.json"):
        data = read_json(p, {})
        vr = (data.get("verifier_result") or {}).get("rewards") or {}
        if "reward" in vr:
            return vr["reward"]
    return None


def cmd_harbor(a) -> None:
    s = state()
    ids = a.ids or [k for k, v in builds().items() if v.get("status") == "valid"]
    for fid in ids:
        tdir = TASKS / task_id(fid)
        res = {}
        for ag, want in (("nop", 0.0), ("oracle", 1.0)):
            out = OUT / "harbor" / task_id(fid) / ag
            shutil.rmtree(out, ignore_errors=True)
            out.mkdir(parents=True)
            log(f"[{fid}] harbor run -a {ag}")
            t0 = time.time()
            r = run([*harbor_cmd(), "run", "-p", str(tdir), "-a", ag, "-k", "1", "-o", str(out), "--no-delete", "-y"],
                    cwd=ROOT, timeout=3600)
            write_text(out / "harbor-cli.log", r.stdout + "\n--- stderr ---\n" + r.stderr)
            reward = read_reward(out)
            res[ag] = {"reward": reward, "expected": want, "ok": reward == want, "seconds": round(time.time() - t0)}
            log(f"[{fid}] {ag}: reward={reward} (expected {want})")
        update_build(fid, harbor=res)


# ---------------------------------------------------------------- stage: mutate

MUTATIONS = [
    ("negate-if", r"^(\s*)(if|elif) (.+):$", lambda m: f"{m.group(1)}{m.group(2)} not ({m.group(3)}):"),
    ("eq-to-ne", r" == ", " != "), ("ne-to-eq", r" != ", " == "),
    ("lt-to-le", r" < ", " <= "), ("gt-to-ge", r" > ", " >= "),
    ("and-to-or", r" and ", " or "), ("or-to-and", r" or ", " and "),
    ("true-false", r"\bTrue\b", "False"), ("false-true", r"\bFalse\b", "True"),
    ("plus-minus", r" \+ ", " - "),
    ("return-none", r"^(\s*)return (?!None\b)(.+)$", lambda m: f"{m.group(1)}return None"),
    ("drop-raise", r"^(\s*)raise (.+)$", lambda m: f"{m.group(1)}pass"),
]


def added_lines(patch_text: str) -> list[tuple[str, int, str]]:
    """(file, new line number, text) for every added line of a unified diff."""
    out, file, ln = [], None, 0
    for l in patch_text.splitlines():
        if l.startswith("+++ "):
            file = l[6:] if l.startswith("+++ b/") else None
        elif l.startswith("@@"):
            ln = int(re.search(r"\+(\d+)", l).group(1))
        elif file and l.startswith("+"):
            out.append((file, ln, l[1:]))
            ln += 1
        elif file and not l.startswith("-"):
            ln += 1
    return out


def cmd_mutate(a) -> None:
    s = state()
    ids = a.ids or [k for k, v in builds().items() if v.get("status") == "valid"]
    for fid in ids:
        mutate_one(fid, a.max_mutants)


def mutate_one(fid: str, max_mutants: int) -> None:
    s = state()
    base, b = s["baseline"], builds()[fid]
    rundir = RUNS / fid
    v = read_json(rundir / "validation.json")
    patch_text = (rundir / "solution.patch").read_text(encoding="utf-8")
    candidates = []
    for file, ln, text in added_lines(patch_text):
        stripped = text.strip()
        if not stripped or stripped.startswith(("#", '"""', "'''")):
            continue
        for name, pat, rep in MUTATIONS:
            if re.search(pat, text):
                new = re.sub(pat, rep, text, count=1)
                if new != text:
                    candidates.append((file, ln, name, text, new))
    # spread over the patch: at most 2 mutants per line, then cap
    per_line, picked = {}, []
    for c in candidates:
        key = (c[0], c[1])
        if per_line.get(key, 0) < 2:
            per_line[key] = per_line.get(key, 0) + 1
            picked.append(c)
    if len(picked) > max_mutants:
        step = len(picked) / max_mutants
        picked = [picked[int(i * step)] for i in range(max_mutants)]
    results = []
    for file, ln, name, old, new in picked:
        reset_checkout(base["commit"])
        apply_patch(rundir / "solution.patch")
        shutil.copyfile(rundir / Path(b["test_file"]).name, CHECKOUT / b["test_file"])
        p = CHECKOUT / file
        lines = p.read_text(encoding="utf-8").split("\n")
        if lines[ln - 1] != old:
            continue
        lines[ln - 1] = new
        p.write_text("\n".join(lines), encoding="utf-8", newline="")
        res = run_suite(CHECKOUT, rundir / "mutation" / "last.xml", [b["test_file"]])
        killed = any(res.get(t) != "passed" for t in v["fail_to_pass"]) or not res
        results.append({"file": file, "line": ln, "operator": name, "original": old.strip(),
                        "mutant": new.strip(), "killed": killed})
    reset_checkout(base["commit"])
    killed = sum(r["killed"] for r in results)
    summary = {"mutants": len(results), "killed": killed,
               "score": round(killed / len(results), 3) if results else None, "results": results}
    write_json(rundir / "mutation.json", summary)
    update_build(fid, mutation={k: summary[k] for k in ("mutants", "killed", "score")})
    log(f"[{fid}] mutation: {killed}/{len(results)} mutants killed")


# ---------------------------------------------------------------- stage: report

def cmd_report(a) -> None:
    s = state()
    base = s["baseline"]
    all_b = builds()
    rows, results = [], []
    for fid in s["proposal"]["selected"] + [k for k in all_b if k not in s["proposal"]["selected"]]:
        if fid not in all_b:
            continue
        f, b = feature_by_id(fid), all_b[fid]
        h = b.get("harbor", {})
        m = b.get("mutation", {})
        rows.append(f"| `{task_id(fid)}` | {f['title']} | {f['area']} | {f['interaction']} | {b.get('f2p', '-')} | "
                    f"{b.get('p2p', '-')} | {b['status']} | {h.get('nop', {}).get('reward', '-')} | "
                    f"{h.get('oracle', {}).get('reward', '-')} | {m.get('killed', '-')}/{m.get('mutants', '-')} | "
                    f"{(b.get('review') or {}).get('verdict', '-')} | ${b.get('cost_usd', '-')} |")
        results.append({"task": task_id(fid), "feature": f, **{k: v for k, v in b.items() if k != 'agents'}})
    valid = [b for b in all_b.values() if b.get("status") == "valid"]
    lines = [
        "# Forgeline Task Factory - Evidence Report", "",
        f"Repository **{REPO_NAME}** at release `{base['ref']}`, commit `{base['commit']}` "
        f"(base suite: {base['passed']} passed, {base['failed']} failed, {base['skipped']} skipped). "
        f"Upstream main checked at `{base['upstream_main_checked']}`.", "",
        f"Generated {time.strftime('%Y-%m-%d %H:%M')}. Valid tasks: **{len(valid)}** of {len(all_b)} built, "
        f"from {len(s['proposal']['candidates'])} proposed candidates.", "",
        "| Task | Feature | Area | Interaction | F2P | P2P | Gate | nop | oracle | Mutants killed | Review | Cost |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|", *rows, "",
        "Expected: nop = 0.0 (feature tests fail, regression tests pass), oracle = 1.0.", "",
        "## Rejected or failed", "",
    ]
    for fid, b in all_b.items():
        if b.get("status") != "valid":
            lines.append(f"- `{fid}`: {b.get('status')} - {'; '.join(b.get('reasons') or [b.get('error', '')])[:600]}")
    lines += ["", "## Candidates not selected", ""]
    for c in s["proposal"]["candidates"]:
        if c["id"] not in s["proposal"]["selected"]:
            lines.append(f"- `{c['id']}` ({c['area']}): {c['title']}")
    write_text(OUT / "REPORT.md", "\n".join(lines) + "\n")
    write_json(OUT / "results.json", {"baseline": base, "tasks": results})
    log(f"wrote {(OUT / 'REPORT.md').relative_to(ROOT)}")


# ---------------------------------------------------------------- main

def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("baseline", "propose", "build", "validate", "repair", "export", "harbor", "mutate", "report", "all"):
        sp = sub.add_parser(name)
        sp.add_argument("ids", nargs="*", help="feature ids (default: all selected / valid)")
        sp.add_argument("--count", type=int, default=5, help="tasks wanted")
        sp.add_argument("--spare", type=int, default=2, help="extra candidates built in case some fail the gate")
        sp.add_argument("--runs", type=int, default=VALIDATION_RUNS)
        sp.add_argument("--max-mutants", type=int, default=15)
    a = p.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    steps = {"baseline": cmd_baseline, "propose": cmd_propose, "build": cmd_build, "validate": cmd_validate, "repair": cmd_repair,
             "export": cmd_export, "harbor": cmd_harbor, "mutate": cmd_mutate, "report": cmd_report}
    if a.cmd == "all":
        for name in ("baseline", "propose", "build", "validate", "repair", "export", "harbor", "mutate", "report"):
            log(f"=== {name}")
            steps[name](a)
    else:
        steps[a.cmd](a)


if __name__ == "__main__":
    main()
