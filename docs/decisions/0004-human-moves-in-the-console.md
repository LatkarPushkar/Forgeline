# 0004 — Every human move on the board, available in the console

| | |
|---|---|
| Status | **Accepted: option A** (2026-10-14, by the repo owner), including move 3 to Ready for Development and Tasks/Bugs as listed; test plan passed 2026-10-14 (see Outcome) |
| Date | 2026-10-14 |
| Affects | `console/` (API and Work items panel); `.claude/jira/jira.ps1` (one new read-only command); the wording of `CLAUDE.md` and `.claude/skills/factory/SKILL.md` |
| Builds on | the story-authorization step merged in pull request 1 (Human Review → In Development) |

## Context

The owner's requirement (2026-10-14): wherever the factory expects a human to move a card, that
card should be visible in the console and movable from it.

Today the console handles one such move: ticking stories in **Human Review** and authorizing them
to **In Development**. It refuses everything else, including Tasks in Human Review.

### Every place the factory waits for a human to move a card

Read from `.claude/skills/factory/SKILL.md`, `CLAUDE.md` and the agent files on 2026-10-14:

| # | Move | Rule in the factory | Who else may make it |
|---|---|---|---|
| 1 | **Human Review → In Development** | The Human Review gate (4b.9): "only the human's manual drag authorizes a build" (`CLAUDE.md`; SKILL line 1009) | nobody; the factory never moves a card out of Human Review |
| 2 | **Parked → In Development** | "Parked is the human decision queue: the factory never dispatches from it and never moves a card out of it — unparking is the human dragging the card to In Development" (SKILL line 889) | nobody |
| 3 | **To Do → Ready for Development** for backlog (P2) stories | "P2/backlog stories never left To Do and are not part of any pass until a human pulls them into one" (SKILL line 1016). For Release 1 the story-writer makes the same move for P0/P1 at Phase 2.5 (SKILL line 738) | the story-writer, for Release 1 only |
| 4 | **Any move of a `factory-manual` item** | "Manual items (`factory-manual`) are NEVER auto-transitioned or worked by the developer — humans own them" (SKILL line 890; `developer.md`, `coordinator.md`) | nobody |

Not card moves, so out of scope: the five approval checkpoints and retro approval (answered in a
run), and production feature-flag flips (done in Unleash).

### What is on the boards now

| Project | Waiting on a human |
|---|---|
| `connectorhub` | 76 stories in Human Review, **1 story in Parked** |
| `pulse` | 16 stories and **1 Task** in Human Review (`PULSE-26`, "Story 20: Export poll results as CSV", typed Task in Jira), 1 story in To Do |

No `factory-manual` items exist on either board yet.

## Options

### A. Support moves 1–4, each as an explicit, allow-listed move — recommended

Generalize the console's one authorize step into a small table of **human moves**, enforced on the
server:

| Move | From → To | Item types | Shown as |
|---|---|---|---|
| Authorize | Human Review → In Development | Story, Task | "Authorize for build" (as today) |
| Unpark | Parked → In Development | Story, Task, Bug | "Return to build" |
| Pull from backlog | To Do → Ready for Development | Story | "Pull into the next planning pass" |
| Manual item | any → any transition Jira allows from its current status | items labelled `factory-manual` only | a per-item status picker |

How it works:

- A new **"Your moves"** view in Work items lists every item a human can move, grouped by move,
  with a count on the chip so it is visible at a glance. Each row offers its move; rows can be
  ticked and moved together within one move type. Search and the other views show the same
  controls on eligible rows.
- Every move keeps today's guards: a fresh read of the board before acting; the server refuses
  any item, status or type not in the table; a confirmation step naming each item and where it
  goes; a plain Jira comment saying a human made the move in the Factory Console; an entry in
  `console/api/.data/authorizations.log`; and the project's `state.json` record updated (as
  authorizations are today), extended to unparking and pulling from the backlog.
- **Manual items** need the list of transitions Jira allows from the current status. The console
  must not call Jira directly (`CLAUDE.md`: everything goes through `jira.ps1`), and `jira.ps1` has
  no command that lists transitions. So this adds one **read-only** command,
  `jira.ps1 transitions <KEY>`, delivered as a patch because the pre-tool-use hook blocks agent
  edits under `.claude/`.

### B. Moves 1–3 only, leaving manual items to Jira

- **For:** no change under `.claude/`; smaller.
- **Against:** leaves the one category the factory says "humans own" outside the console, against
  the requirement.

### C. A general status picker for any item

- **Against:** lets a click move a card past a gate the factory owns (for example Code Review →
  QA Review), which bypasses review, QA or PM acceptance. Rejected.

## Recommendation

**Option A.** Two points for the owner to confirm in the decision:

1. **Move 3's destination.** The rules say a human "pulls" a backlog story into a pass but do not
   name the status. This record assumes **Ready for Development**, the status the story-writer
   uses for Release 1; the factory then moves it to Human Review at the next planning pass.
2. **Tasks and Bugs.** This record includes **Tasks** in Authorize and Unpark (as `PULSE-26` shows,
   real Release 1 work can be typed Task), and **Bugs** in Unpark (a parked bug fix is the same
   human decision). Bugs are never authorized from Human Review because bugs never sit there.

The wording in `CLAUDE.md` ("only the human's manual drag") and the matching lines in
`SKILL.md` change to "the human's own move — dragging the card in Jira, or moving it in the
Factory Console", so the documents describe both ways. `SKILL.md` is under `.claude/` and is
delivered in the same patch. Slack's rule is unchanged: a Slack reply still can never move a card.

## Test plan

On a throwaway project (`tkdemo`) with its own Jira project, or, if one cannot be created, on
issues the owner names for the purpose. Never on `pulse` or `connectorhub` items unless the owner
picks them.

| # | Test | Pass |
|---|---|---|
| 1 | "Your moves" view lists every eligible item, grouped by move, with the right counts | matches a fresh `jira.ps1 search` |
| 2 | Authorize a Story and a Task from Human Review | both land in In Development, each with the console comment; `state.json` updated |
| 3 | Unpark a Story from Parked | lands in In Development; comment; `state.json` updated |
| 4 | Pull a To Do story into Ready for Development | lands there; comment |
| 5 | Manual item: the picker offers exactly the transitions `jira.ps1 transitions` returns; move it one step | lands in the chosen status; comment |
| 6 | Refusals: an AI item through the manual picker; a Code Review story through any move; a Bug through Authorize; a request without the console's Origin | all refused by the server, nothing moved |
| 7 | Stale state: move an item in Jira by hand, then submit the old move from the console | refused because the fresh board read shows the new status |
| 8 | `jira.ps1 transitions` makes no change in Jira | the issue's history shows no new entry |

Results go into "Outcome". If a test fails, the record says so and that part is not merged.

## Consequences

- Every human decision on the board can be made from the console; Jira stays fully usable for
  the same moves.
- The console can write to Jira in four defined ways instead of one. Each is allow-listed on the
  server and leaves a human-attributed comment and a log entry.
- As today, this is not a technical lock: a local agent could still call `jira.ps1 transition`
  directly. The rule stays enforced by the factory's instructions.

## Rollout

Console changes on their own branch and pull request with this record linked; the `jira.ps1`
command and the `CLAUDE.md` / `SKILL.md` wording as a patch in the same pull request, applied with
the owner's go-ahead.

## Outcome

Tested 2026-10-14 on a throwaway project, `fctest`, with its own Jira project `FCT` (created
for the purpose; `tkdemo` has no Jira project). No `pulse` or `connectorhub` item was touched.
Board: FCT-2 Story and FCT-3 Task in Human Review, FCT-4 Story in Parked (and in a wave's parked
list), FCT-5 Story in To Do, FCT-6 `factory-manual` Task, FCT-7 Bug in To Do, FCT-8 Story in
Code Review.

| # | Result | Evidence |
|---|---|---|
| 1 | Pass | "Your moves 5" = FCT-2, 3 (authorize), 4 (unpark), 5 (pull), 6 (manual); the same five a fresh `jira.ps1 search` gives. The confirmation groups the ticked items by move with each destination |
| 2 | Pass | FCT-2 and FCT-3 in In Development, each commented "Moved by a human in the Factory Console (Human Review -> In Development)"; both in `authorized` and `human_authorizations` with from/to/move |
| 3 | Pass | FCT-4 in In Development, commented; recorded as `unpark`, and removed from the wave's `parked` list |
| 4 | Pass | FCT-5 in Ready for Development, commented; recorded as `pull`, not added to `authorized` |
| 5 | Pass | The picker offered exactly the nine statuses `jira.ps1 transitions FCT-6` lists other than its current one; FCT-6 moved to Ready for Development, commented |
| 6 | Pass, after a fix | Refused, nothing moved: transitions for an AI item (400), FCT-8 in Code Review, the Bug FCT-7, a manual move with no, the current, or an unknown status, a key from another project, a write with no `Origin` and with a foreign one (403). **First run found a defect:** an AI item sent with `to: "Done"` was not refused; the server ignored `to` and made the item's own move (FCT-2 went to In Development, never to Done). Fixed: a `to` on a non-manual item that is not its move's destination is now refused. Re-run refused it. FCT-2 was put back in Human Review and `state.json` reset before tests 2 to 5 |
| 7 | Pass | FCT-8 offered for authorize in the console, then moved to Code Review in Jira before confirming; the console refused ("a Story in Code Review"), no comment, no `state.json` entry |
| 8 | Pass | FCT-6's changelog, comments and `updated` time identical before and after `jira.ps1 transitions` and the console's picker read |

Also changed while testing: the refusal message for a manual item no longer lists its current
status as an allowed move, and manual rows show "→ your choice".

The `CLAUDE.md` / `SKILL.md` wording (`docs/patches/human-moves-wording.patch`) was applied on 2026-10-14 with the owner's go-ahead.

Every move and refusal is in `console/api/.data/authorizations.log`. The Jira project `FCT`
cannot be deleted through `jira.ps1` (the client never deletes); the owner can remove it in
Jira's project settings, and `output/fctest/` can be deleted.

## Later finding

**2026-10-15: unparking did not clear the factory's parked entry.** The record says unparked items
leave the waves' parked lists. The console removed an entry only when it was exactly the key
("CHUB-11"). The factory writes entries with a reason after the key ("CHUB-11 (token guard 2nd trip,
2026-10-15)"), so when the owner unparked CHUB-11 at 08:30 IST on 15 Oct, the move itself was right
(Jira, the audit trail and the log all record it) but the Waves table kept showing CHUB-11 as parked.
The test plan only had a bare-key entry (FCT-4), so it did not catch this. Fixed: an entry is
cleared when it starts with the key and the key ends there (CHUB-11 never matches CHUB-110), pinned
by `console/api/test/parked-entry.test.ts`. The stale `connectorhub` entry was removed by hand, as
the console would have done.
