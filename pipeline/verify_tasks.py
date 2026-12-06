#!/usr/bin/env python3
"""Re-runs the official Harbor validation matrix on every task package. Needs only Docker and Harbor 0.25.

    python pipeline/verify_tasks.py [tasks_dir] [--jobs-dir DIR]

For each task: `harbor run -p <task> -a nop -k 1 ...` must give reward 0.0 and
`harbor run -p <task> -a oracle -k 1 ...` must give 1.0. Prints a table and writes
verify-results.json next to the jobs. Exit code 0 only when every task matches.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent


def harbor_cmd():
    exe = shutil.which("harbor")
    if exe and os.name != "nt":
        return [exe]
    # Some Windows machines block the generated harbor.exe launcher: run the same CLI through Python.
    venv_py = HERE.parent / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    return [str(venv_py if venv_py.exists() else sys.executable), str(HERE / "hb.py")]


def reward_of(job_dir: Path):
    for p in job_dir.rglob("reward.txt"):
        try:
            return float(p.read_text().strip())
        except ValueError:
            return None
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("tasks_dir", nargs="?", default=str(HERE.parent / "out" / "tasks"))
    ap.add_argument("--jobs-dir", default=str(HERE.parent / "out" / "verify-jobs"))
    a = ap.parse_args()
    tasks = sorted(p for p in Path(a.tasks_dir).iterdir() if (p / "task.toml").exists())
    jobs = Path(a.jobs_dir)
    rows, ok_all = [], True
    for t in tasks:
        row = {"task": t.name}
        for agent, want in (("nop", 0.0), ("oracle", 1.0)):
            out = jobs / t.name / agent
            shutil.rmtree(out, ignore_errors=True)
            out.mkdir(parents=True)
            t0 = time.time()
            cmd = [*harbor_cmd(), "run", "-p", str(t), "-a", agent, "-k", "1", "-o", str(out), "--no-delete", "-y"]
            r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace",
                               env={**os.environ, "PYTHONIOENCODING": "utf-8"})
            (out / "harbor-cli.log").write_text(r.stdout + "\n--- stderr ---\n" + r.stderr, encoding="utf-8")
            reward = reward_of(out)
            row[agent] = reward
            row[f"{agent}_seconds"] = round(time.time() - t0)
            ok_all &= reward == want
        row["ok"] = row["nop"] == 0.0 and row["oracle"] == 1.0
        rows.append(row)
        print(f"{t.name:<52} nop={row['nop']}  oracle={row['oracle']}  {'OK' if row['ok'] else 'MISMATCH'}", flush=True)
    jobs.mkdir(parents=True, exist_ok=True)
    (jobs / "verify-results.json").write_text(json.dumps(rows, indent=2), encoding="utf-8")
    print(f"\n{sum(r['ok'] for r in rows)}/{len(rows)} tasks match the matrix (nop 0.0, oracle 1.0)")
    sys.exit(0 if ok_all and rows else 1)


if __name__ == "__main__":
    main()
