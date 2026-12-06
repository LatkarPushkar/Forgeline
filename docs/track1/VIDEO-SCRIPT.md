# Walkthrough video: script (about 6 minutes after editing)

Record the screen at 1920×1080 with a terminal (font 16+) and VS Code or a browser for files.
The live run takes about 10 minutes; speed up or cut the waiting parts when editing.

## Before recording

1. Docker Desktop is running (`docker version` shows a Server version).
2. Open a terminal in `C:\Users\PushKar\Desktop\forgeline-click`.
3. `.venv\Scripts\python pipeline\hb.py --help` works (Harbor 0.25).
4. Optionally run `claude --version` to show the agent runtime.

## Scenes

| # | Time | Show | Say |
|---|---|---|---|
| 1 | 0:00 | `README.md` (logo, the table) | "Forgeline Task Factory turns pallets/click at release 8.5.1 into Harbor feature-development tasks automatically. Nothing is hand-written." |
| 2 | 0:30 | The pipeline diagram in README | "Nine stages: baseline, propose, build with Forgeline's story-writer, developer and reviewer agents, a deterministic gate in Docker, a repair round, Harbor export, the nop and oracle checks, mutation testing, and a report." |
| 3 | 1:00 | Terminal: `$env:FORGELINE_OUT="demo-out"; python pipeline\forgeline_tf.py all --count 1 --spare 0` | "A fresh end-to-end run into a separate folder. It checks out the base commit and proves the suite is green..." |
| 4 | 1:30 | The log: `propose` lists 8 candidates, one starred | "Opus proposed new features, avoiding anything upstream already did after 8.5.1. The pipeline picks the most different ones by area, module and interaction." |
| 5 | 2:00 | The log: story-writer, developer, reviewer lines; open `demo-out\runs\<id>\agents\` | "Each feature gets its own worktree. The story-writer writes the requirement document, the developer implements it and writes the hidden tests, and the reviewer audits that every test traces to a requirement and can fail." |
| 6 | 3:00 | The log: `VALID f2p=… p2p=… runs=3` | "The gate runs the whole suite in the task's Docker image, offline, three times: the new tests fail on the base commit, pass with the solution, and all 2434 existing tests pass in both states." |
| 7 | 3:30 | The log: harbor nop 0.0 and oracle 1.0; mutation line | "Then Harbor's official checks: nop scores 0.0, oracle 1.0. Mutation testing breaks the solution line by line to prove the tests catch it." |
| 8 | 4:00 | VS Code: `out\tasks\click-feature-duration-param-type\` tree: `instruction.md`, `task.toml` (base_commit), `environment\Dockerfile`, `solution\`, `tests\fail_to_pass.json`, `tests\test.sh` | "This is a Harbor package: the instruction is the only thing the solver sees; task.toml records the repo, the full base commit and the licence." |
| 9 | 4:45 | Terminal: `python pipeline\verify_tasks.py` (or one task with nop and oracle, if short on time) | "Anyone can re-run the matrix with Docker and Harbor only: every task gives 0.0 and 1.0." |
| 10 | 5:15 | `out\REPORT.md`: the table, mutation scores, failure cases | "Seven tasks across seven areas, each validated three times, plus the failure cases we met and how the pipeline handles them." |
| 11 | 5:45 | `docs\track1\TECHNICAL.md` | "Design decisions, models and assumptions are documented here. Thank you." |

## If the live run fails on camera

Show the shipped evidence instead: `out\logs\` and `out\runs\<feature>\agents\` contain the full agent
transcripts of the real run, and `out\harbor\` contains the Harbor job outputs.
