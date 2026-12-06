# Walkthrough video: script (5:50)

The video (`docs/track1/forgeline-demo-video.mp4`) is built automatically from real artefacts by `video/build_video3.py`:
- terminal scenes replay the real logs of `init`, the humanize run, `verify_tasks.py` and the click bug-fix/change run, sped up;
- GitHub scenes scroll full-page captures of the public repository.

There is no narration: captions only, in a band below the picture so they never cover it, with original
generated ambient music underneath. The closing "Thank you" ends 4 seconds before the video ends.

| # | Time | Show | Captions |
|---|---|---|---|
| 1 | 0:00 | README: summary table | "Forgeline Task Factory: one reusable pipeline that turns any Python repository into validated Harbor tasks of three kinds, new features, behaviour changes and bug fixes." / "Nothing is hand-written. 10 valid tasks on the compulsory repository click, and a second repository, humanize." |
| 2 | 0:25 | README: quick start and the profile | "Everything specific to a repository lives in one small profile; the pipeline code has none." / "Tasks come from the proposer agent, or from your own plain-English requests." |
| 3 | 0:50 | Terminal: `init` on python-humanize/humanize | "A new repository, humanize: init finds the release, licence, source layout, tests and test dependencies by itself, and writes the profile." |
| 4 | 1:15 | Terminal: the written requests, then propose | "Here the tasks are two written requests. The proposer turns each one into a full specification, keeping the user's intent." |
| 5 | 1:40 | Terminal: build (story-writer, developer, reviewer) | "Each task is built in its own git worktree: the story-writer writes the requirements, the developer the code and hidden tests," / "and the reviewer audits the tests. One fix round follows when it asks for changes." |
| 6 | 2:15 | Terminal: validate, repair and export (one task rejected) | "The gate runs the whole suite in the task's Docker image, offline, three times: new tests must fail before and pass after." / "One request fails, gets a repair round, fails again, and is rejected with its reason. It is never shipped." |
| 7 | 2:40 | Terminal: Harbor nop/oracle and mutation testing | "Harbor's own checks on the valid task: nop scores 0.0 and oracle scores 1.0." / "Mutation testing: the hidden tests catch 15 of 15 broken versions of the solution." |
| 8 | 3:05 | GitHub: the humanize instruction (title, user story, first criteria), zoomed | "The instruction is all the solver sees: a title, a user story and numbered acceptance criteria with exact inputs and results." |
| 9 | 3:30 | GitHub: `out/REPORT.md`, the 7 click tasks (nop/oracle) and the validation matrix | "The compulsory repository, click: 7 feature tasks, every one valid, nop 0.0 and oracle 1.0." / "The validation matrix: hidden tests fail on the release and pass with the solution; every existing test passes in both." |
| 10 | 4:00 | Terminal: `verify_tasks.py` on the 7 click packages, re-run on the latest commit | "Anyone can re-check every package with Docker and Harbor alone, no model: verify_tasks.py, re-run on the latest commit." |
| 11 | 4:25 | Terminal: click run with `--kinds bugfix,change` (abridged) | "Asked for bug fixes and a behaviour change on click, the proposer found two real bugs in release 8.5.1 and one change." / "A change may retire only the old tests it replaces: declared, audited, and proven to fail." / "The change first failed the limit (11 cases of one test). The limit now counts test functions, as documented, and the task was re-validated." |
| 12 | 4:55 | GitHub: `out/click-kinds/REPORT.md`, validation matrix and variation | "All three are valid with the same matrix, and the report measures variation across kinds, areas and modules." |
| 13 | 5:20 | GitHub: TECHNICAL.md, Results | "The design, the results and the limits are documented in the repository." / "Thank you." |
