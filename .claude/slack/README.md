# Slack Integration

The factory's human-in-the-loop channel. When the pipeline needs a **decision or input from you**, it pings Slack and accepts your reply **either in the question's thread or as a normal channel message** — so you do not have to sit watching a terminal to keep a build moving.

Slack is **never** a gate on correctness: a failed or unconfigured Slack call degrades to the normal terminal prompt. It never blocks, never fails a build, and never approves anything on your behalf.

## Setup (one time, ~3 minutes)

1. https://api.slack.com/apps (open in a web BROWSER - this is the developer portal, not the Apps page inside the Slack desktop app) -> **Create New App**. Fastest path: **From a manifest** -> choose your workspace -> paste `app-manifest.yaml` from this folder (it sets the name AND all three scopes in one step) -> Next -> Create, then skip to step 3. Otherwise choose **Blank app** (Slack renamed this from "From scratch") and add the scopes in step 2 by hand.
2. **OAuth & Permissions** → **Bot Token Scopes**, add:
   | Scope | Why |
   |---|---|
   | `chat:write` | post messages (required) |
   | `channels:history` | read your reply in a **public** channel (required for `ask`) |
   | `groups:history` | same, if the channel is **private** (use instead of the above) |
3. **Install to Workspace** → Allow. Copy the **Bot User OAuth Token** (`xoxb-...`).
4. In Slack, invite the bot to the channel — a bot cannot post to a channel it has not joined:
   ```
   /invite @Software Factory
   ```
5. Copy the channel ID (channel name → bottom of the dialog; `C...` public, `G...` private). Prefer the ID over `#name` — it survives renames.
6. `cp config.local.ps1.example config.local.ps1` and fill in. Optionally set `SLACK_MENTION` to `"<@U...>"` (your member ID, in angle brackets) to be really @-pinged on blocking gates.
7. Verify:
   ```
   powershell -File .claude/slack/slack.ps1 test
   ```
   Expect three OK lines — auth, post, and **can read replies**. If the third is a WARN, `notify` works but `ask` cannot hear you; add the history scope and reinstall.

`config.local.ps1` is gitignored. The bot token never appears in a command line, in `factory-audit.log`, or in any generated project.

## Commands

All Slack calls go through `slack.ps1`. Nothing else talks to the Slack API.

```
slack.ps1 test
slack.ps1 notify "<text>" [-Title t] [-Context c] [-Level info|good|warn|error] [-Links "Label=url;..."] [-Mention]
slack.ps1 ask    "<question>" [-Options "yes | no"] [-TimeoutSec 540] [-PollSec 15] [-Links "..."] [-Mention]
slack.ps1 wait   -Thread <ts> [-Channel <id>] [-TimeoutSec 540] [-PollSec 15]
slack.ps1 url
```

### `notify` — fire and forget
Announcements: run started, wave deployed, gate failed, run complete. Never gates: on any failure it prints `WARN` and exits 0.

### `ask` — post, then wait for your reply
Posts the question, then polls for your answer. It looks in BOTH the question's thread AND top-level channel messages posted after it — so just typing in the channel works, which is what most people actually do. Anything posted *before* the question is ignored, so a stale "yes" can never be mistaken for an answer to this one. Prints exactly one sentinel as its **last line**:

| Last line | Meaning | What the orchestrator does |
|---|---|---|
| `REPLY: <text>` | you answered (thread or channel) | treat it exactly as if typed in the terminal |
| `TIMEOUT` | nobody replied in `-TimeoutSec` | fall back to the terminal prompt |
| `UNAVAILABLE` | Slack unconfigured or unreachable | fall back to the terminal prompt |

Exit code is `0` in all three cases — the **last line is the contract**, not the exit code. `TIMEOUT` and `UNAVAILABLE` are not failures; they mean "ask in the terminal instead."

Only your reply counts: the bot's own messages, join/leave noise, and other bots are ignored.

> **Why both places?** Requiring a threaded reply is a trap — people read the question and answer in the channel. That silently produced a `TIMEOUT` while the answer sat visibly in the channel. `slack.ps1 peek` lists recent messages with thread counts if you ever need to debug this.

### `wait` — resume a long wait without re-posting
An agent's shell call is capped at roughly 600 seconds, so a gate you might not answer for an hour cannot be one giant `ask`. `ask` therefore prints `THREAD: <channel> <ts>` **before** it starts polling. To keep waiting, call:

```
slack.ps1 wait -Thread <ts> -TimeoutSec 540
```

for up to **3 rounds (~27 minutes)** per gate, then stop and let the human resume it. Polling forever wakes the orchestrator over and over and burns context for nothing while they are simply away.

Stopping costs nothing: a reply posted later is still found by the next `wait` on the same ts, because the poll reads everything posted after the question. Answer hours later and it is picked up on the next check.

**Never re-run `ask` to keep waiting** — that re-posts the question and spams the channel.

`-Links` takes the same `Label=url;Label=url` spec as `jira.ps1 -Refs`, and drops empty/`MISSING` urls, so an unpublished page is never posted as a dead link.

## Where the factory pings you

| Moment | Call | Waits for you? |
|---|---|---|
| Run start / run complete | `notify` | no |
| Approval checkpoints #1–#5 | `ask` | **yes** |
| Risk register — High risks needing a decision | `ask` | **yes** |
| **Human Review gate (4b.9)** — authorize stories to build | `ask` | **yes** |
| `AWAITING_HUMAN_AUTHORIZATION` — nothing left to dispatch | `ask` | **yes** |
| Story **Parked** (gate budget or token overrun) | `notify -Level warn -Mention` | no |
| Wave deployed / promoted to prod | `notify` | no |
| Gate failure, red suite, security CRITICAL/HIGH | `notify -Level error` | no |
| Retrospective ready for approval | `ask` | **yes** |

The blocking ones carry the same links the Jira card carries, so you can review from your phone and reply `yes`.

## Rules

- **Never a gate.** Slack failures degrade to terminal prompts. A build is never blocked, failed, or approved because of Slack.
- **Never auto-approves.** No reply means no approval — `TIMEOUT` falls back to asking you, it does not assume consent.
- The **Human Review gate is unchanged**: authorizing a story to be built is still a manual move of the Jira card. A Slack reply can tell the factory to re-check the board; it can never move a story into In Development on your behalf.
- Secrets stay in `config.local.ps1` (gitignored).
- Opt out for a run by replying `skip slack` at the pre-flight.
