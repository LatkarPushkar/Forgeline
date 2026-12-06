# Software Factory: 10-minute demo script

Main story: **ShubhaLakshmi-Jewels**, a real Java desktop billing app for a silver jewellery shop. The factory has never seen it before.
Proof of delivery: **corner-shop Change 001**, a change request that made it through every gate.
Benchmark beat: the **shop-python** task set.

Numbers in this script come from the project files as of 2026-12-05. Before the day, rerun the "Check the numbers" step in the checklist.

---

## The one-line pitch

> "You give the factory an idea or an existing repo. 21 AI agents plan, build, review, test and ship it. A human approves every decision that matters, and nothing ships unless it is proven."

Say it at 0:00 and again at 9:30.

---

## Timeline

| Time | Section | Screen |
|---|---|---|
| 0:00 | 1. The problem | Console home (Portfolio) |
| 1:00 | 2. What the factory is | Portfolio, then CLAUDE.md pipeline table (optional) |
| 2:00 | 3. Adopting a real repo | Jewels project page, Analysis, Requirements |
| 4:00 | 4. Knowledge graph (wow moment) | `/projects/shubhalakshmi-jewels/graph` |
| 5:30 | 5. A change request, gate by gate | Jewels Kanban board, then corner-shop board and change |
| 8:00 | 6. Task mode | `/tasks/shop-python-tasks` |
| 9:00 | 7. Close | Portfolio "Delivered" log |

---

## 1. The problem (0:00 – 1:00)

**Screen:** Console home, http://localhost:4310

**Say:**
> "AI can write code fast. The hard part is everything around the code: knowing what to build, not breaking what already works, and proving the result. Most AI coding tools stop at 'here's a diff'. A real team has requirements, reviews, QA, and someone who signs off before anything reaches production."
>
> "So we built the whole team, not just the coder."

**Audience should notice:** this is a working product with projects in it, not slides.

---

## 2. What the factory is (1:00 – 2:00)

**Screen:** Portfolio. Point at the project cards (5 projects: greenfield, adopted, and task sets).

**Say:**
> "The factory has 21 specialised agents: a requirements researcher who interviews you, a product manager, a spec writer, a UX designer, developers, an adversarial code reviewer, QA, security scanning, deployment and a retrospective that makes the agents learn."
>
> "It works two ways. Greenfield: give it an idea and it builds the project. Brownfield, which is what I'll show today: give it a codebase it has never seen, and it learns it well enough to change it safely."
>
> "One rule runs through everything: the factory never decides for you. Five approval checkpoints, plus a Human Review gate where nothing gets built until a person moves the card."

**Click:** nothing yet. Keep it moving.

---

## 3. Adopting a real repo (2:00 – 4:00)

**Screen:** Jewels project page → Analysis → Requirements.

**Say:**
> "This is ShubhaLakshmi Jewels, a real app a jewellery shop uses for billing. It's JavaFX with a PostgreSQL database. I pasted the GitHub URL into the Console and the factory imported a copy. The original repo is never pushed to."
>
> "Then the codebase-analyst agent read all of it and rebuilt what the factory would have produced if it had built the app itself."

**Click:** Analysis. Scroll to the Summary and Tech Direction table.

> "It worked out what the business does: Issue bills, Receive entries, a running silver-fine balance per customer. And it found that all the logic lives in UI controllers, there are zero automated tests, and there's no schema migration tool. That's the honest state of a lot of real code."

**Click:** Requirements.

> "Then it reconstructed **28 requirements** across 6 epics, each one traced to the exact file and method that implements it, and each one marked UNTESTED, because nothing is tested yet. A human approved this baseline at Checkpoint B before any change could start."

**Audience should notice:** real file paths and method names next to every requirement. It isn't making things up.

---

## 4. Knowledge graph (4:00 – 5:30)

**Screen:** `/projects/shubhalakshmi-jewels/graph`, Files view, Labels on.

**Say:**
> "Before changing anything, the factory builds a knowledge graph of the code: files, imports, tests, requirements and what implements what."

**Click:** Fit. Point at the HUD readout in the corner (23 source files, about 3,800 lines, 47 import edges, 0 test files).

> "Each colour is a part of the app. This yellow readout is the live state: 23 source files, zero tests."

**Click:** the `DatabaseConnection.java` node (the biggest hub).

> "This is the most depended-on file: 9 other files import it, and it has no tests. The details panel shows its impact closure, meaning everything that could break if you touch it. That's exactly what the reviewer and the developer get handed before a change."

**Optional, if there is time:** switch to the Folders view to show the architecture at a glance.

**Fallback:** if the graph page is slow, open `output/shubhalakshmi-jewels/.factory/knowledge-graph.html` (the static export) or Pulse's graph, which is bigger (103 source files, 44 tests, 32 routes).

---

## 5. A change request, gate by gate (5:30 – 8:00)

### 5a. The Jewels change (5:30 – 6:30)

**Screen:** Jewels project page → `requirements-change-1.md` (or its card), then the **Kanban board** `/projects/shubhalakshmi-jewels/board`.

**Say:**
> "The shop's real complaint: the screens get clipped on small laptops with Windows scaling, and the app freezes while saving or exporting. So the change request was: 'Check the application's responsiveness'."
>
> "The factory turned that into Epic 7, with requirements for every screen at four resolutions, a never-freeze rule, and an enabler: since the app has no tests, the first story is to add a test harness, because our gate refuses any change without tests."
>
> "Those stories are now in Jira and on this board. They're waiting for a human. The factory will not start coding until I move them myself."

**Audience should notice:** the board readout ("Waiting on you"), and that the factory stopped by design.

### 5b. A change that made it through every gate (6:30 – 8:00)

**Screen:** `/projects/corner-shop/board`, then the corner-shop project page, under **Change requests**.

**Say:**
> "Here's what happens after you authorize. This is a different adopted project, a Python shop. The request was to add discount codes."

Walk the gates, pointing at the card's journey:

1. **Authorize:** "A human clicked authorize. Agents are blocked from doing that, by a hook, not by politeness."
2. **Developer + integration gate:** "The developer added **48 tests**. Every single one was proven **red-before-green**: it fails on the old code and passes with the change. 48 out of 48. A test that can't fail doesn't count."
3. **Reviewer:** "The reviewer is adversarial. It sent the work back **twice** before approving. That's the ↺ came back tag on the card."
4. **QA → PM UAT:** "QA passed, then the product-manager agent accepted it in UAT."
5. **Done:** "Total cost of this change: **$5.36**."

> "Every one of those gates can say no, and when it does, the work goes back, not forward."

**Fallback:** if the board doesn't load, open `output/corner-shop/.factory/state.json` and read the `gates` block aloud, or use a screenshot taken the night before.

---

## 6. Task mode (8:00 – 9:00)

**Screen:** `/tasks/shop-python-tasks`

**Say:**
> "One more thing. The same machinery can turn any codebase into a benchmark for AI coders. It writes a task, a reference solution and hidden tests, then proves the tests fail before and pass after."
>
> "On this Python project it made 9 validated tasks. We ran two models on them: Sonnet solved 9 out of 9 for 93 cents. Haiku also solved 9 out of 9, for **6 cents**. So on this kind of code, the cheap model is enough, and now we have evidence instead of a guess."

**Audience should notice:** the solver tiles with cost.

---

## 7. Close (9:00 – 10:00)

**Screen:** Portfolio, the **Delivered** log.

**Say:**
> "To recap: it read a real codebase it had never seen, mapped it, turned a vague complaint into traced requirements, and it won't touch the code until a human says go. When it does ship, every test is proven able to fail, a reviewer tries to refute the work, and QA and the product owner sign off."
>
> "You give the factory an idea or an existing repo. 21 AI agents plan, build, review, test and ship it. A human approves every decision that matters, and nothing ships unless it is proven."
>
> "Thank you."

---

## Pre-demo checklist

### The night before
- [ ] **Console up:** run `console/start.cmd` and open http://localhost:4310. Check the Portfolio loads.
- [ ] **Jewels state:** the board shows the change-1 stories (Jira project `SLJ`, stories SLJ-8 onwards). On 2026-12-05 the stories existed in Jira (`jira.ps1 info SLJ-8` found them) but Jira's search did not return them yet, so the board said "no stories yet". Click **Refresh** on the board. If it is still empty, open the SLJ board in Jira directly. If Jira is unreachable on the venue network, the board shows a message instead, so take a screenshot of the board as soon as it fills.
- [ ] **Graph built:** open `/projects/shubhalakshmi-jewels/graph`. If it says "not built", click Build (about 1 s for this repo).
- [ ] **corner-shop board** shows Change 001 in Done with the ↺ came back tag.
- [ ] **Task set page** `/tasks/shop-python-tasks` shows the solver tiles.
- [ ] **Check the numbers:** if the projects changed, update the figures in this script (28 requirements, 23 files, 48 tests, $5.36, 9/9).
- [ ] **Screenshots** of every screen in the timeline, saved in one folder in timeline order, as the backup deck.
- [ ] **Backup video:** screen-record one full run-through of this script.

### On the day
- [ ] Browser tabs open in timeline order:
  1. `http://localhost:4310/`
  2. `http://localhost:4310/projects/shubhalakshmi-jewels`
  3. `http://localhost:4310/projects/shubhalakshmi-jewels/graph`
  4. `http://localhost:4310/projects/shubhalakshmi-jewels/board`
  5. `http://localhost:4310/projects/corner-shop/board`
  6. `http://localhost:4310/projects/corner-shop`
  7. `http://localhost:4310/tasks/shop-python-tasks`
- [ ] Zoom the browser to 125% so the back row can read it.
- [ ] Turn off notifications (Slack, Windows).
- [ ] Don't start a new factory run during the demo. Everything shown is already produced.
- [ ] If the Console shows "Not found" on a new page, the server is running old code: restart it with `console/start.cmd`.

---

## Fallbacks at a glance

| If this fails | Do this |
|---|---|
| Console won't start | Switch to the screenshot deck, with the same script |
| Graph page slow or blank | Open `output/shubhalakshmi-jewels/.factory/knowledge-graph.html` |
| Jira unreachable (board empty) | Use the screenshot of the board and say "this is live Jira, the network here blocks it" |
| corner-shop board fails | Read the gates from `output/corner-shop/.factory/state.json` |
| Running out of time | Skip section 6 (task mode), go straight to the close |

---

## Judge Q&A prep

**How is this different from Copilot, Cursor or Devin?**
Those are coders. This is the whole delivery team around the coder: requirements interview, product plan, spec, design, adversarial review, QA, UAT and deployment, with humans holding the approvals. The developer agent is one of 21.

**What stops the AI from approving its own work?**
Separate agents with separate jobs (the reviewer never writes code, QA never reviews its own tests), and hard blocks: a pre-tool hook refuses an agent's attempt to authorize, rework or deliver a change. Only a person, in a terminal or by clicking in the Console, can do that.

**What if the AI writes tests that always pass?**
Every new test must fail on the old code and pass on the new code (red-before-green). In corner-shop, all 48 were checked. The reviewer also audits tests specifically for tautologies.

**What does it cost?**
The corner-shop change request cost $5.36 end to end, including three review rounds. Every agent run's tokens are recorded, and the retrospective uses them to tune which model each agent runs on.

**Does it work on any language?**
The knowledge graph and gates have adapters per test runner. Jest and pytest are proven end to end, and this Java/JUnit project is the first JUnit adoption. Go is supported but not yet proven.

**What about existing failing tests or messy legacy code?**
The suite is run at adoption to take a baseline. Tests that already fail are recorded and never blamed on a change. Jewels had zero tests, so the factory's own first story for it is adding a test harness.

**Where does it deploy?**
Four local environments on minikube (dev, qa, uat and prod), built once and promoted, never rebuilt. Jewels is a desktop app, so its deploy stages are skipped and recorded as "not deployable".

**Is the human just a rubber stamp?**
No. Checkpoints publish the document to Confluence first, the human can edit it there, and the edited page becomes the source of truth. Silence is never consent: no reply means the factory waits.

**What's the retrospective?**
After every story, cheap rules flag anything that cost extra (rework, bugs, rejections). Once enough flags pile up, a retrospective writes evidence-based feedback that each agent reads on every future run.

**What would you build next?**
Proving the Go and JUnit adapters end to end, and running the full Jewels change through to delivery.
