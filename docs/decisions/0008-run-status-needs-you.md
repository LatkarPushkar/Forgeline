# 0008 — Show "needs you" only when the factory is actually waiting for you

| | |
|---|---|
| Status | **Accepted: option A** (2026-10-15, by the repo owner); tests 1 to 7 passed 2026-10-15, test 8 waits for a live run (see Outcome) |
| Date | 2026-10-15 |
| Affects | `console/` only (run status in the API, labels and the "waiting for you" counts in the web app) |
| Found by | the owner, 2026-10-15: "Sometimes it does not require human input but the run status still shows needs your input" |

## Context

### How a run's status is set today

The console drives `/factory` through the Claude Agent SDK. A run's status comes from two places
(`console/api/src/runs.ts`):

- **`needs_input`** ("Needs your decision"): the factory called `AskUserQuestion` or asked for a tool
  permission, and the console holds the request until a human answers. This is always right.
- **`waiting`** ("Waiting for you"): set at the **end of every turn** (line 277), whatever ended it.
  The console then counts the run under "Waiting for you" in the status bar, the Portfolio tile and
  the project card.

A turn ends for at least three different reasons:

1. the factory asked the human something in its message (an approval checkpoint, the Human Review
   gate, a parked story);
2. it reported progress or finished, and has nothing to wait for;
3. it started work in the background (a subagent, a long build or deploy) and ended its turn to let
   that work run. When the work finishes, a task notification starts a new turn **without any human
   message**.

Only the first needs the human. All three show the same status.

### Evidence from the `connectorhub` run

The run started from the console on 13 Oct (session `4e5353e3…`) has had 40 turns so far. **15 of them
were started by a background-task notification, not by the human.** Each turn before them ended with
background work still running, and the console showed "Waiting for you" until the work finished.
The run used 29 subagents and 4 background shell commands.

### Why "is something running in the background?" is not enough

The turns that ended with background work running were not all free of questions:

- 14 Oct 07:28: "Both decisions are recorded…", then background work started. **No input needed.**
- 14 Oct 02:02: the Human Review gate, "nothing I'm allowed to build yet": **the human was needed**,
  and background work was running too.

So background work and a pending question are independent. The console can see the first from the
SDK stream. Only the factory knows the second, and today it does not say so in a form the console
can read.

### Precedent

The console already asks the factory to include literal markers so it can react: "Checkpoint #N",
"Human Review gate" and "Retrospective approval" (`consoleNote`, line 171). The factory has
followed them.

## Options

### A. The factory says when it needs you; the console tracks background work (recommended)

1. **Marker:** the console's note to the factory gains one line. When a message ends the turn
   because the factory is waiting for the human (a question, an approval, a decision, a card to
   move), its last line is the literal text `[[waiting for you]]`. The console strips the marker
   from what it displays.
2. **Background work:** the console tracks work the factory starts in the background, from the SDK
   stream (subagent and shell tool calls that run in the background), and clears each one when its
   task notification arrives or the run stops.
3. **Status at the end of a turn:**

   | Marker? | Background work running? | Status | Label | Counts as "waiting for you"? |
   |---|---|---|---|---|
   | yes | either | `waiting` | Waiting for you | yes |
   | no | yes | `working` (new) | Working in the background | no |
   | no | no | `idle` (new) | Paused | no |

   `needs_input` is unchanged (always counts). A **Paused** run still accepts a message, as any run
   between turns does today.
4. **Safety net for a forgotten marker:** the gates the console already recognises ("Checkpoint #N",
   "Human Review gate", "Retrospective approval") count as the marker too. So a missed marker can
   never hide an approval checkpoint; at worst a plain question shows as Paused.

### B. Background tracking only

Status `working` while background work runs, `waiting` otherwise. No change to what the factory is
told. Wrong both ways, by the evidence above: the Human Review gate at 02:02 would show "Working",
hiding the one thing that needed the human, and a finished turn still shows "Waiting for you".

### C. Guess from the message text

Treat a turn as waiting for the human when its last message ends with a question mark, or matches
words like "approve" or "reply". Fragile: progress reports quote questions, and many real requests
are not phrased as questions.

## Recommendation

**Option A.** The factory states the one fact only it knows, and the console states the one fact
only it can see. The marker follows the pattern the console already relies on, and the checkpoint
fallback means an approval can never be hidden.

## Test plan

| # | Test | Pass |
|---|---|---|
| 1 | Turn ends with the marker | status **Waiting for you**; counted in the status bar, Portfolio tile and project card; the marker is not shown in the conversation |
| 2 | Turn ends while background work runs, no marker | status **Working in the background**; not counted; when the task notification starts the next turn, status returns to Running |
| 3 | Turn ends, nothing running, no marker | status **Paused**; not counted; a message from the human still starts a turn |
| 4 | Checkpoint safety net | a message containing "Checkpoint #3" but no marker shows **Waiting for you** |
| 5 | Question while background work runs | marker plus background work: **Waiting for you** |
| 6 | `AskUserQuestion` and permissions | unchanged: **Needs your decision** with the answer form |
| 7 | Old runs | runs saved with `waiting` load and display as before |
| 8 | Live run | on a real run (a fresh throwaway project, or the next `connectorhub` session with the owner's go-ahead): a subagent launch shows Working, and the next approval shows Waiting for you |

Tests 1 to 7 use a scripted stand-in for the SDK stream in a small test harness, so they do not
need a live factory run. Test 8 is the live check. Results go into "Outcome". If a test fails, the
record says so and that part is not merged.

## Consequences

- "Waiting for you" means the factory is actually waiting for you, so the counts and the status bar
  can be trusted.
- Two new statuses (Working in the background, Paused) make clear what a run is doing between
  turns.
- The factory gets one more instruction from the console. If it forgets the marker on a plain
  question, that run shows Paused rather than Waiting for you. Approval checkpoints are covered by
  the safety net.

## Rollout

Console-only change, on its own branch and pull request with this record linked. No `.claude/`
change: the instruction travels in the console's note to the factory, which applies to runs started
or resumed from the console after the change.

## Outcome

Built and tested 2026-10-15. One change from the design above, for the better: the console does
not pair tool calls with task notifications to track background work. The Agent SDK emits
`background_tasks_changed`, the full set of live background tasks whenever it changes, and its own
documentation recommends that level signal over pairing start and finish events, because a missed
event cannot then leave a stale "working" status. Tasks the SDK marks `ambient` (watchers) are
ignored.

Also fixed, found while building: when a background task's notification started a new turn,
nothing set the run back to Running, so it kept showing "Waiting for you" through the whole turn the
factory ran by itself. A turn the orchestrator starts on its own now sets Running.

Tests 1 to 7 run the console's real message loop (`pump`) with a scripted SDK stream, the run
store pointed at a scratch folder: `npm test` in `console/api` (`test/run-status.test.ts`).

| # | Result | Evidence |
|---|---|---|
| 1 | Pass | Marker as the last line: Waiting for you; the marker appears in neither `lastMessage` nor any event. Counting: the status bar, Portfolio tile and project card count only `waiting` and `needs_input` (unchanged code), so Working and Paused are not counted |
| 2 | Pass | Turn ends with a reviewer running: Working; the task finishes: Paused; the factory continues by itself: Running; it ends asking nothing: Paused |
| 3 | Pass | Progress report, nothing running: Paused |
| 4 | Pass | "Checkpoint #3", "Human Review gate", "Retrospective approval" without the marker: Waiting for you. And a gate mentioned only earlier in the turn ("Checkpoint #3 approved, moving on") does **not** count: only the last message decides |
| 5 | Pass | Marker while a task runs: Waiting for you. Ambient tasks and subagent text never decide the status |
| 6 | Pass | A pending question or permission (`needs_input`) stays Needs your decision through background updates; the code that opens the answer form is unchanged by the diff. A failed turn is Failed, whatever it said |
| 7 | Pass | Saved runs: `waiting` and `idle` survive a restart; `running`, `working` and `needs_input` become Interrupted; the background count resets to 0. The live store loaded as before (the `connectorhub` run stays Waiting for you: its last message asks how to continue with CHUB-11) |
| 8 | Pending | Needs a live run: the next `connectorhub` session, with the owner's go-ahead, or a throwaway project |

The tests can fail: with the old rule ("every turn end is waiting") put back, tests 2, 3, 4b and 5b
fail; with the new rule, all 10 pass.
