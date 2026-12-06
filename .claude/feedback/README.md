# Agent Feedback (from approved retrospectives)

One file per pipeline agent (`developer.md`, `qa.md`, `reviewer.md`, ...),
holding dated, human-approved feedback from cadence-triggered retrospectives. The
orchestrator injects each agent's file into its context on every spawn as
"LESSONS FROM PAST RETROSPECTIVES".

- Written ONLY by the Phase 5.5 retrospective step, ONLY after human approval.
  (The pre-tool-use hook blocks all other `.claude/` writes but allowlists this
  directory.)
- Entry shape:

  ```markdown
  ## 2026-07-11 - {project} cycle {C}
  - {imperative, generalizable feedback} (evidence: {what happened})
  ```

- Recurring issues get escalated by the retrospective agent: if feedback here
  keeps being violated, promote it into the agent's permanent instruction file
  in `.claude/agents/` (a human/maintenance edit, outside factory runs).
- Keep entries generalizable — project-specific detail belongs in the retro
  page in Confluence, not here.
