# 0009 — Story moves happen on the board, and the run carries on by itself

| | |
|---|---|
| Status | **Accepted: option A, with the three token guards** (2026-10-15, by the repo owner); test plan passed 2026-10-15 (see Outcome) |
| Date | 2026-10-15 |
| Affects | `console/` only (run page, a board watcher in the API, the console's note to the factory) |
| Builds on | 0004 (human moves in the console), 0008 (run status) |

## Context

The owner's rule (2026-10-15):

> The movement should never happen through the run. Allow the story movement only from Work items.
> If the human moved it via the Jira board, then it will just mention that in the run window and the
> program continues.

### What happens today

- **The run page offers moves.** At the Human Review gate it embeds the whole Work items panel with
  its move controls (`run.ts` line 173), plus an "I have authorized stories. Read the board" button
  that sends the factory a reply.
- **The run waits for a typed answer after a move.** When the factory stops for a move (the Human
  Review gate, a parked story, `AWAITING_HUMAN_AUTHORIZATION`), it ends its turn and waits for a
  reply. Moving the card, in the console or in Jira, does not reach the run. On 15 Oct the owner
  unparked CHUB-11 in Work items at 08:30; the `connectorhub` run went on showing "Needs your
  decision", because it was waiting for a message that never came.
- The factory's own rules already say a chat reply never moves a card or authorizes a build (SKILL:
  "A Slack reply NEVER moves a story into In Development"; the Human Review gate: "verify via the
  board"). So a reply only ever told the factory to look at the board. The board is the source of
  truth, and the run should follow it without needing a reply.

### Can the console see a Jira move?

Yes, cheaply. `jira.ps1 search` with `status CHANGED AFTER "<time>"` lists every item moved since a
time: since the `connectorhub` run stopped at 08:25 on 15 Oct, it returns 34 items (the CHUB-11
unpark and the 33 authorizations). `jira.ps1 history` (decision 0007) then shows each move's
from-status, to-status and attribution. The factory comments on every move it makes ("Status -> X -
by factory agent: …") and the console comments on its own ("Moved by a human in the Factory
Console"); a drag on the Jira board carries no such comment.

## Options

### A. Moves on the board only; the console tells the run, which continues (recommended)

1. **No moves in the run window.** The run page drops the embedded Work items panel and the "I have
   authorized stories" button. When the factory is waiting for a move, the run page shows which
   items are waiting and a link: "Make your moves in Work items →" (the project page, Your moves
   view). Moves are made there or on the Jira board, nowhere else.
2. **The console watches the board for a waiting run.** While a run is Waiting for you or Paused
   (decision 0008), the console checks its project's board once a minute for human moves made since
   the run stopped: the moves in decision 0004's table (authorize, unpark, pull, any move of a
   manual item), made either in Work items or by dragging in Jira. A move by a factory agent (its
   attribution comment) is never counted.
3. **The run window says what happened, and the run continues.** For each batch of human moves the
   console adds a notice to the run window ("CHUB-11 moved Parked → In Development on the Jira board,
   08:30") and sends the factory one message, written by and labelled as the console:
   `[Factory Console] The human moved: CHUB-11 Parked → In Development (Jira board, 08:30). Re-read
   the board and continue.` The factory re-reads the board itself, as its rules require, so the
   message is a prompt, not an authority.
4. **What the console tells the factory.** More lines in its note:
   - when it stops because it is waiting for a story move (the Human Review gate, a parked story,
     awaiting authorization), the last line of that message is `[[waiting for a move]]` instead of
     `[[waiting for you]]` (decision 0008), so the console knows a move is what it waits for. As a
     fallback, a message naming the "Human Review gate" counts as waiting for a move;
   - never ask the human to reply in order to move or authorize a story; say which move is needed,
     that it is made in Work items or on the Jira board, and that you will continue when it is made;
   - a `[Factory Console]` message only reports moves on the board; it never answers an approval
     checkpoint or any other question.
5. **What a move does not do.** It never answers an approval checkpoint (#1 to #5) or a retrospective
   approval: those still need the human's reply in the run. A run waiting for a checkpoint is not
   continued by a board move.

### Token guards (added before building, at the owner's request)

Waking the factory costs a turn: it re-reads its session. On the `connectorhub` run the first call
of a turn read a median of about 236k cached tokens when the human replied and 514k when a
background task finished (up to about 630k), and up to about 590k uncached tokens when the cache had
expired. The board watcher itself uses no Claude tokens (it is a PowerShell search against Jira).
Today the human wakes the factory once after moving cards ("ready"); option A must cost no more:

1. **Settle window.** Wait until the board has been quiet for 3 minutes after the last human move,
   then send one message covering every move. Several bursts of moves make one wake, not several.
2. **Wake only for a move.** Send the message only when the run is Waiting for you **for a move**
   (`[[waiting for a move]]`, or the Human Review gate). When the run is Paused, or waiting for an
   answer or an approval checkpoint, the moves are noted in the run window and nothing is sent.
3. **One wake per stop.** After the console has woken the run, it sends nothing more until the run
   stops again.

### B. Notice only, no automatic continue

The run window shows the move, and the human still sends a reply to continue. Simpler, but it
keeps the extra step the owner asked to remove.

### C. Keep moves in the run page as well

Rejected by the owner's rule.

## Recommendation

**Option A.** The board is the only place a story moves, the run hears about it within a minute,
and the factory carries on without a typed reply, while every approval checkpoint still needs one.

## Test plan

| # | Test | Pass |
|---|---|---|
| 1 | Run page at the Human Review gate | no move controls and no "I have authorized" button; a list of what is waiting and the link to Work items |
| 2 | Move in Work items while a run waits for it | within a minute: a notice in the run window and one `[Factory Console]` message; the run turns Running and the factory re-reads the board |
| 3 | Move by dragging in Jira | the same, the notice saying "Jira board" |
| 4 | Several moves at once | one notice and one message listing them all |
| 5 | A factory agent's own move | never reported |
| 6 | Run waiting at an approval checkpoint (#1 to #5) | a board move is reported in the window but does **not** continue the run |
| 7 | A move while the run is Running or Working | not sent mid-turn; reported when the run next stops |
| 8 | No run for the project, or the run stopped | no watching, no messages |
| 9 | Cost | one search per waiting project per minute; nothing when no run waits; no Claude tokens until a wake |
| 10 | Settle window | moves in two bursts a minute apart: one message, sent 3 minutes after the last move |
| 11 | Wake only for a move | Paused run, or a run waiting for an answer: moves noted, nothing sent |
| 12 | One wake per stop | a move after the console's message, before the run stops again: noted when it stops, no second message meanwhile |

Tests 2, 3 and 5 need real moves. They run on a throwaway project with its own Jira project and a
scripted stand-in for the run, never on `pulse` or `connectorhub` unless the owner picks the items.
Results go into "Outcome". If a test fails, the record says so and that part is not merged.

## Consequences

- Story moves happen in one place (Work items, or the Jira board), never in the run window.
- A run waiting for a move continues on its own within a minute of the move.
- Approval checkpoints are unchanged: they still need a reply.
- The console sends the factory messages of its own. They are labelled `[Factory Console]`, report
  only board moves, and the factory verifies them against the board.

## Rollout

Console-only change, on its own branch and pull request with this record linked. The new instruction
reaches runs started or resumed from the console after the change.

## Outcome

Built and tested 2026-10-15. The watcher is `console/api/src/move-watch.ts`; the run changes are in
`runs.ts` (the `[[waiting for a move]]` marker, `wakeForMoves` with the one-wake guard, the note to
the factory); the run page no longer embeds Work items.

One refinement made while testing, against test 7: the watcher looks back to its last report (for a
new run, the run's start), so a move made while the factory was mid-turn is noted at its next stop.
Such a move only gets a note, never a wake: the factory may already have read it, and it is not the
move the factory stopped for. Without this, a run could be woken the moment it stopped, before the
human had made the move it asked for.

**Scripted** (`npm test` in `console/api`, `test/move-watch.test.ts`, Jira and the run stubbed): 25 of
25 pass across the three test files. Removing the settle window or the one-wake guard makes their
tests fail.

**Live**, against a throwaway Jira project `FCW` ("fcwatch", four stories put in Human Review by a
factory agent), with a stand-in for the run (only the wake and the note stubbed: no factory session,
no tokens). After the run's stop time: FCW-1 moved through the console's Work items endpoint, FCW-2
moved with no comment (as a drag on the Jira board), FCW-3 moved with a factory agent's attribution,
FCW-4 left alone.

| # | Result | Evidence |
|---|---|---|
| 1 | Pass | Run page at the Human Review gate (a stand-in run with no session): no Work items panel, no move controls, no "I have authorized" button; the explanation, **Make your moves in Work items →** (to the project page) and "Waiting for your move (1): FCW-4 … Human Review → In Development" |
| 2 | Pass | FCW-1, moved in Work items, reported as "(Work items, 09:15)" |
| 3 | Pass | FCW-2, dragged, reported as "(Jira board, 09:15)" |
| 4 | Pass | One message covering both: "The human moved on the board: FCW-1 …; FCW-2 … Re-read the board and continue." |
| 5 | Pass | FCW-3 (factory agent's move) and FCW-4 (not moved) not reported |
| 6 | Pass | A message naming "Checkpoint #N" or "Retrospective approval" waits for an answer, so moves are only noted (scripted) |
| 7 | Pass | Runs that are Running or Working are not watched; moves made mid-turn are noted at the next stop and never wake the run (scripted) |
| 8 | Pass | Only Waiting and Paused runs with a project are watched (scripted) |
| 9 | Pass | A check takes 3 to 4 s of Jira calls and no Claude tokens; unchanged items are not re-read the next minute |
| 10 | Pass | Live: the first check, seconds after the moves, settled and sent nothing; a check 4 minutes later sent the one message. Two bursts a minute apart: the clock restarts at the later one (scripted) |
| 11 | Pass | Paused, or waiting for an answer: noted, not sent (scripted). On the real `connectorhub` run, stopped before this change and waiting for an answer, the watcher wrote one summarised note of the 34 moves since it stopped (the CHUB-11 unpark at 08:30 and 33 authorizations from 08:49), "Not sent to the factory: it is waiting for your answer, not a move", and did not wake it |
| 12 | Pass | After a wake, further moves are noted until the run stops again (scripted) |

Cleanup: the stand-in run and `output/fcwatch/` were removed. The `FCW` Jira project can only be
deleted in Jira.
