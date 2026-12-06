# Factory ↔ Bitbucket Integration

At the end of every pipeline run (Step 4h), the factory publishes the generated
project to **Bitbucket Cloud**: it creates the repository if it doesn't exist
(always private) and pushes the full git history — one commit per pipeline
phase, Jira keys in the messages.

All Bitbucket calls go through one script: **`.claude/bitbucket/bitbucket.ps1`**
(REST API 2.0 + the git push itself). Nothing else in the factory talks to
Bitbucket directly, and **credentials never appear in a git command line** — the
push authenticates through an in-process `http.extraHeader`, so no secret ever
reaches `factory-audit.log`, the process list, or the generated repo's
`.git/config`.

---

## One-time setup

### 1. Create a credential
Either of these works (both use HTTP Basic auth):

- **Scoped Atlassian API token** (recommended — app passwords are being phased out):
  <https://id.atlassian.com/manage-profile/security/api-tokens> → **Create API
  token with scopes** → app: **Bitbucket** → select ALL of these scopes:

  | Scope | Why |
  |---|---|
  | `read:account` | *optional* — lets `test` print who you are |
  | `read:workspace` | `test` command — verify workspace access |
  | `read:repository` | check whether the repo exists; git fetch/clone |
  | `write:repository` | the git push itself |
  | `admin:repository` | create the repo when it doesn't exist |
  | `read:project` | file repos under a workspace project |
  | `read:pullrequest` | read PR diffs for the reviewer (PR-per-wave flow) |
  | `write:pullrequest` | open / approve / decline / comment / merge PRs |

  ⚠️ Bitbucket's granular scopes are **NOT hierarchical** — `admin` does *not*
  include `read`/`write`. Tick read + write + admin individually, or pushes
  fail with 403. Scopes can't be changed after creation — a wrong token must
  be re-created. Username = your Atlassian account **email**.

  ⚠️ A classic/unscoped API token (the kind the Jira integration uses) will get
  **401 Unauthorized** from Bitbucket — the two products need different tokens.
- **App password** (if your account still allows creating them):
  <https://bitbucket.org/account/settings/app-passwords/> → permissions
  **Account: Read**, **Repositories: Read + Write + Admin**, **Projects: Read**.
  Username = your Bitbucket **username** (Personal settings → Account settings).

### 2. Add credentials
```powershell
cd C:\Users\PushKar\Desktop\factory\.claude\bitbucket
Copy-Item config.local.ps1.example config.local.ps1
notepad config.local.ps1
```

Set:
| Variable | Example | Notes |
|---|---|---|
| `BITBUCKET_WORKSPACE` | `myteam` | The part after `bitbucket.org/` in your URLs |
| `BITBUCKET_USERNAME` | `pushkar` | Bitbucket username (or Atlassian email for API tokens) |
| `BITBUCKET_APP_PASSWORD` | `ATBB...` | The credential from step 1 |
| `BITBUCKET_PROJECT_KEY` | `FACT` | *Optional fallback* — used only when no `-Project` is passed |

**Per-project grouping:** Bitbucket workspaces can't be created via the API, so the
factory gives each generated project its own **Bitbucket project** inside the
workspace: `bitbucket.ps1 ensure-project "<name>" <KEY>` (idempotent), then repo
creation carries `-Project <KEY>`. The key matches the project's Jira key so both
tools share one workspace identity per project. Creating projects needs the token
to have **project admin** scope (`admin:project` — tick it alongside the repository
scopes); with only `read:project` the publisher falls back to the workspace default.

`config.local.ps1` is gitignored — it is never committed.

### 3. Verify the connection
```powershell
.\bitbucket.ps1 test
```
Expected: `OK - authenticated as <you> ...` plus the workspace name. Fix any
credential errors before running `/factory`.

---

## Command reference

| Command | What it does |
|---|---|
| `bitbucket.ps1 test` | Verify credentials + workspace access |
| `bitbucket.ps1 repo-exists <slug>` | Prints `true` / `false` |
| `bitbucket.ps1 create-repo <slug> "<desc>"` | Create a **private** repo → prints clone URL |
| `bitbucket.ps1 ensure-repo <slug> "<desc>"` | Create only if missing → prints `exists:`/`created:` + URL |
| `bitbucket.ps1 push <localPath> <slug> [branch] ["<desc>"]` | Ensure repo exists, set `origin`, push (branch defaults to the current one) |
| `bitbucket.ps1 repo-url <slug>` | Print the repo's web URL |
| `bitbucket.ps1 create-pr <slug> <src> <dest> "<title>" ["<desc>"]` | Open (or reuse) a PR; prints `PR <id> <url>` |
| `bitbucket.ps1 pr-for-branch <slug> <src>` | Print the open PR id for a source branch (or `NONE`) |
| `bitbucket.ps1 pr-info <slug> <prId>` | Print `STATE <state> <url>` |
| `bitbucket.ps1 update-pr <slug> <prId> "<desc>"\|@<file> ["<title>"]` | Replace the PR description (and the title, if given). `@path` reads the description from a UTF-8 file - use it for multi-line markdown. Reviewers and the close-branch setting are kept |
| `bitbucket.ps1 pr-diff <slug> <prId>` | Print the PR's raw unified diff (what the reviewer reviews) |
| `bitbucket.ps1 comment-pr <slug> <prId> "<text>"` | Post a comment (a reviewer remark) |
| `bitbucket.ps1 approve-pr <slug> <prId>` | Approve the PR |
| `bitbucket.ps1 decline-pr <slug> <prId> ["<reason>"]` | Decline the PR |
| `bitbucket.ps1 merge-pr <slug> <prId> [strategy]` | Merge (`merge_commit`\|`squash`\|`fast_forward`), closes the branch |
| `bitbucket.ps1 enable-pipelines <slug>` | Turn on Bitbucket Pipelines CI for the repo (Step 4h runs this after the first push so the generated `bitbucket-pipelines.yml` executes; needs the `admin:repository` scope the token already has) |

Slugs are lowercased automatically, so passing `{project_name}` as-is is fine.

---

## How it plugs into `/factory`

| Pipeline point | Bitbucket action |
|---|---|
| **Pre-flight** (session start) | `test` — verify credentials, or the user replies `skip bitbucket` |
| **Step 4h** (after validation + fix loop) | `push output/{project} {project_name}` — repo auto-created if missing, full history pushed |
| **Phase 5** report | Repo web URL printed in the completion summary |
| **Change requests** (backlog additions) | Same repo — the new commits are pushed on top |

New repos are always created **private**. Repos are never deleted or
force-pushed by the factory.
