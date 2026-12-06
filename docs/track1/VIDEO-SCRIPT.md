# Walkthrough video: script (6 minutes)

The video is built automatically from real artefacts by `video/build_video2.py`:
- terminal scenes replay the real logs of `init`, the humanize run and the click bug-fix/change run, sped up;
- GitHub scenes scroll the public repository.

Narration uses the Windows voice "David" (slow, calm), with original ambient music underneath.

| # | Time | Show | Say |
|---|---|---|---|
| 1 | 0:00 | README (logo, summary table) | "Forgeline Task Factory is a reusable pipeline. Point it at any Python repository and it produces validated Harbor tasks of three kinds: new features, behaviour changes and bug fixes. Its agents propose them, or you write them yourself." |
| 2 | 0:30 | README: quick start and the profile table | "Everything specific to a repository lives in one small profile. The pipeline code has none. A single init command inspects a repository and writes that profile." |
| 3 | 1:00 | Terminal: `init https://github.com/python-humanize/humanize` | "Here it meets a new repository, humanize. It finds the latest release, the licence, the source layout, the tests and the test dependencies, all by itself." |
| 4 | 1:30 | Terminal: the written requests, then `all --requests` and propose | "This time the tasks come from plain-English requests. The proposer turns each request into a full specification, keeping the user's intent." |
| 5 | 2:00 | Terminal: build (story-writer, developer, reviewer) | "Forgeline's agents build each feature in its own worktree. The story-writer writes the requirements, the developer writes the code and hidden tests, and the reviewer audits the tests." |
| 6 | 2:50 | Terminal: validate and export | "The gate runs the whole suite in the task's Docker image, offline, three times. New tests must fail before and pass after, and existing tests must keep passing. One request fails here, so it is rejected with its reason." |
| 7 | 3:20 | Terminal: Harbor and mutation | "Then Harbor's official checks: nop scores zero, oracle scores one. Mutation testing proves the hidden tests catch broken code." |
| 8 | 3:50 | GitHub: a humanize task package and its instruction | "The output is a standard Harbor package. The instruction is all the solver sees; task dot toml records the repository, the exact commit and the licence." |
| 9 | 4:30 | Terminal: click run with `--kinds bugfix,change` (propose, build, validate, Harbor) | "On the compulsory repository click, asked for bug fixes and a behaviour change, the proposer found two real bugs in release eight point five point one. A change may retire only the old tests it replaces, declared, audited and proven." |
| 10 | 5:00 | GitHub: `out/click-kinds/REPORT.md`, validation matrix and variation | "Every report carries the validation matrix and measures the variation across kinds, areas and modules. Anyone can re-check every package with Docker alone, without any model." |
| 11 | 5:30 | TECHNICAL.md: "Reusable on any repository" | "The design, its limits and the evidence are documented in the repository. Thank you." |

The closing "Thank you" ends 4 seconds before the video ends.
