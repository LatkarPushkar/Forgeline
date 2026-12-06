# 0007 — Make code review and rework visible on the board

| | |
|---|---|
| Status | **Accepted: options 1A and 2A** (2026-10-15, by the repo owner); tests 1 to 6 passed 2026-10-15, test 7 waits for a real run (see Outcome) |
| Date | 2026-10-15 |
| Affects | `.claude/skills/factory/SKILL.md` (board rules for review and rework); `.claude/jira/jira.ps1` (one new read-only command); `console/` (Work items) |
| Found by | the owner, 2026-10-15: for `connectorhub`, a story went to Return to Development or Code Review, but neither transition shows in Jira or the Factory Console |

## Context

### What happened to CHUB-11

CHUB-11 (Story 1, Tenant Data Isolation Foundation, size XL) has been through six code-review
rounds over three pull requests. Jira's history shows:

| When | Move | By |
|---|---|---|
| 14 Oct 13:09 | In Development → Return to Development → In Development | reviewer, then coordinator, same minute |
| 14 Oct 17:32 | the same | the same |
| 14 Oct 23:31 | the same | the same |
| 15 Oct 08:19 | the same | the same |
| — | Code Review | **never** |

Each rejection carries the reviewer's reason as a comment ("CHANGES_REQUESTED on PR #3: misleading
security comment in 0015; drift tests run against a partially migrated DB"). The status changes
themselves last less than a minute.

### Why Return to Development is never seen

The rules make rework **auto-dispatched**: the coordinator moves a rejected story from Return to
Development back to In Development and restarts its developer immediately (SKILL lines 886–887).
That is deliberate: rework outranks everything. But the Jira board and the console show only the
current status, so a card that sits in Return to Development for seconds is never seen. `CLAUDE.md`
promises the opposite: "the board always shows what came back and why".

The rules also contradict each other. SKILL line 881 says that after `CHANGES_REQUESTED` "the
HUMAN authorizes the rework by moving it to In Development"; lines 886–887 say the coordinator does
it, which is what happens.

### Why Code Review is never seen

SKILL says a story moves to **Code Review** when its PR opens (lines 881, 1030, 1087). It has no rule
for a story split across several PRs. Those are the L/XL stories that `CLAUDE.md` ships "per sub-task
chunk". CHUB-11 ships in five chunks. When chunk 1a's PR opened, the coordinator wrote on the card:
"The story moves to Code Review when its last chunk's PR opens." That rule is not in the
instructions; the coordinator filled the gap. So a chunked story stays in In Development through
every review until its last chunk, which for CHUB-11 is days.

### A trap for any fix: not every pass through Return to Development is a rejection

CHUB-12 to CHUB-24 went Human Review → Return to Development → In Development at 07:33–07:37 on
14 Oct, with no factory comment: moves made by hand in Jira at the Human Review gate. PULSE-7 and
PULSE-13 went To Do → Return to Development when QA failures were routed back on 9 Oct. A marker for
"came back" must count rejections, not every visit to the column.

### Related, not part of this record

CHUB-11 was parked at 15 Oct 08:25 by the token-budget guard (second trip: about 1.8 M used against
a 1.4 M estimate). Unparking is the owner's move (Your moves in the console).

## Options

### Part 1: the board rules (SKILL)

**1A. Chunked stories show Code Review per chunk (recommended).** For a story shipped in chunks:

- a chunk's PR opens → story to **Code Review** (`-Agent coordinator`, comment naming the chunk and PR);
- that chunk `APPROVED` and merged, more chunks to come → back to **In Development**
  (`-Agent coordinator`, comment "chunk 1b merged; next: 1c");
- `CHANGES_REQUESTED` → **Return to Development**, as for any story;
- the last chunk merged → on through QA Review and PM Review as usual.

The card then sits in Code Review whenever a human could be reading its PR.

**1B. Keep the story in In Development during chunk reviews** and write that down. Matches today's
behaviour, but the board never shows a review in progress for exactly the stories that take longest.

Either way, line 881's "the HUMAN authorizes the rework" is corrected to the coordinator's pickup,
matching lines 886–887 and practice.

### Part 2: seeing rework that lasted seconds

**2A. Read it from Jira's history and mark the card (recommended).**

- **Jira card:** the rejecting agent (reviewer, qa, product-manager) adds a `came-back` label when it
  moves a story to Return to Development. The card on the Jira board then carries the mark, and the
  board can filter on it. The reason stays in the comment, as today.
- **Console list:** one extra search per board read finds every story moved into Return to
  Development from In Development, Code Review, QA Review or PM Review (JQL `status CHANGED FROM
  "<stage>" TO "Return to Development"`, one clause per stage). Those get a **Came back** marker.
  The hand moves from Human Review are excluded by construction. PULSE-7 and PULSE-13 (To Do →
  Return to Development, QA routing) are caught by a To Do clause.
- **Console detail:** expanding a story fetches its history once, through a new read-only
  `jira.ps1 history <key>` command (status changes with time, plus the factory attribution
  comments), and shows "Came back 4 times · last 15 Oct 08:19 · reviewer: <reason>" and a short
  status timeline.

**2B. Let the card wait in Return to Development** until the developer has actually started. Still
minutes at most, so still rarely seen, and it delays the work rework is supposed to rush. Rejected.

## Recommendation

**1A and 2A.** The board then shows a review whenever one is in progress, and anything that came
back stays marked, on the Jira card and in the console, however briefly it sat in Return to
Development.

## Test plan

| # | Test | Pass |
|---|---|---|
| 1 | `jira.ps1 history CHUB-11` | lists the same status changes as Jira's own history (14 so far), with times and the factory comment for each; read-only (the issue's changelog and comments are unchanged) |
| 2 | Console list, `connectorhub` | CHUB-11 marked **Came back**; CHUB-12 to CHUB-24 (hand moves at the Human Review gate) not marked; stories never sent back not marked |
| 3 | Console list, `pulse` | PULSE-7 and PULSE-13 marked |
| 4 | Console detail, CHUB-11 | "Came back 4 times", the last at 15 Oct 08:19 with the reviewer's reason, and the timeline |
| 5 | Cost | the extra search adds under 2 s to a board read on `connectorhub` |
| 6 | SKILL text | the chunk rule, the corrected line 881 and the `came-back` label read consistently across lines 881, 886–887, 1030, 1087, 1091 and 1102; no other rule changes |
| 7 | Live behaviour (after rollout) | on the next chunk PR of a real run: the story enters Code Review when the PR opens and leaves it when the chunk merges; on the next rejection the card gets `came-back` |

Test 7 needs a real factory run, so it is checked on the next one and reported here afterwards.
Results go into "Outcome". If a test fails, the record says so and that part is not merged.

## Consequences

- A review in progress is visible on the board, for chunked stories too.
- Rework stays auto-dispatched and fast, and is still visible afterwards: on the Jira card (label and
  comment) and in the console (marker, reason, timeline).
- One more Jira search per console board read; one history read per story a human expands.

## Rollout

Console changes and the `jira.ps1` `history` command on their own branch and pull request with this
record linked. The SKILL changes as a patch in the same pull request, applied with the owner's
go-ahead and **only while no factory run is active** on any project: the pre-tool-use hook blocks
`.claude/` edits during a run, and a run should not change rules mid-wave. A `connectorhub` run was
active on the morning of 15 Oct.

## Outcome

Tested 2026-10-15 on the live boards, read-only. Changes:

- `jira.ps1 history`: `docs/patches/jira-history-command.patch`, applied (40 added lines, no other command changed).
- Console: `came-back` search alongside the board read; `GET /api/projects/:name/items/:key/history`; the **Came back** tag, view and detail in Work items.
- SKILL: `docs/patches/review-rework-visibility-skill.patch`, **not applied**: a `connectorhub` run was active (commits at 08:25, CHUB-11 moved at 08:30), and rules must not change mid-run.

| # | Result | Evidence |
|---|---|---|
| 1 | Pass | `history CHUB-11`: 16 status changes (now including the 08:25 park and the 08:30 unpark) and 27 comments, oldest first; each rejection is followed by its attribution comment and the reviewer's reason. The issue's changelog count, comment count and `updated` time were identical before and after |
| 2 | Pass | Console, `connectorhub`: only CHUB-11 marked **Came back**; none of CHUB-12 to CHUB-24 (hand moves at the Human Review gate) |
| 3 | Pass | Console, `pulse`: PULSE-7 and PULSE-13 marked |
| 4 | Pass | CHUB-11 opened: "Came back 4 times", newest first, each "from In Development · reviewer" with the reason (PR #3, PR #2 re-review, PR #2, PR #1); the 16-move timeline is open, with only the four rejections highlighted |
| 5 | Pass | The extra search takes 1.5 s; run alongside the board search, a full board read is 3.4 s on `connectorhub` and 2.5 s on `pulse` |
| 6 | Pass | Patch read through: line 881's contradiction replaced by the coordinator's pickup; the chunk rule stated once (after 881) and referenced from the foundation step and the wave loop; the `came-back` label at review, QA and PM rejection, through the existing `backfill-label` command; no other rule changed; `git apply --check` clean |
| 7 | Pending | Needs a real run after the SKILL patch is applied |

Found while testing: the timeline first highlighted every move into Return to Development, including
the hand move at the Human Review gate; it now highlights rejections only.
