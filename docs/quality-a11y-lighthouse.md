# Accessibility & Lighthouse Audits — What They Are and Why the Factory Needs Them

A plain-language explainer for the newest quality gate in the Software Factory.
No prior knowledge assumed.

---

## 1. The two tools, in simple words

### Accessibility testing (axe-core)

"Accessibility" (often shortened to **a11y**) means the website works for
*everyone*, including people who cannot use it the "normal" way:

| Person | What they need from the site |
|---|---|
| Someone with low vision | Text with enough colour contrast; descriptions on images (alt text) |
| Someone who cannot use a mouse | Every button and link reachable with the keyboard alone |
| Someone using a screen reader (software that reads the page aloud) | Properly labelled buttons, forms, and page structure |

**axe-core** is a free, industry-standard scanner that opens a page and lists
violations automatically — for example: *"this button has no label"* or *"this
grey text on a white background fails the contrast standard."* It runs inside
the Playwright tests the factory already uses, so a violation becomes a
**failed test**.

### Lighthouse

**Lighthouse** is a free Google tool that loads a page exactly like a visitor
would and scores it **0–100** in four areas:

| Category | The question it answers |
|---|---|
| **Performance** | Does the page load fast? |
| **Accessibility** | Same concerns as above, measured at page level |
| **SEO** | Can Google understand and rank the page? (titles, descriptions, crawlability) |
| **Best practices** | General web hygiene — secure requests, no browser errors, correct images |

---

## 2. Why the factory needs them

**The gap in one sentence: the factory *promises* these qualities but never
*checks* them.**

Walk through how a project like editorial-cms is built:

1. At the very first approval checkpoint, the requirements say things like
   *"SEO-friendly public site"* and *"basic accessibility (alt text, keyboard
   navigation)."* These are agreed, paid-for features.
2. The UX-designer agent then writes binding design rules — *"all colour
   combinations must meet the AA contrast standard"* — and every developer
   agent is told to follow them.
3. But **no machine ever verifies any of it happened.** QA writes a handful of
   manual keyboard checks; nobody measures contrast, page speed, or SEO — at
   all.

Now compare that with how the factory treats its other promises:

| Promise | How it is verified today |
|---|---|
| "The features work" | 120 Playwright tests must pass before anything promotes |
| "The code is secure" | 4 scanners (secrets, static analysis, dependencies, live attack) gate the build |
| "The site is accessible" | **Nothing** — trust only |
| "The site is fast" | **Nothing** — trust only |
| "The site is SEO-friendly" | **Nothing** — trust only |

Accessibility, speed, and SEO are the only promised qualities running on trust
alone. This gate closes that hole.

**A real-world analogy:** today the factory checks that the car *drives*
(functional tests) and *won't be stolen* (security scans), but never checks the
*seatbelts* (accessibility) or the *fuel efficiency* (performance) that were
advertised on the brochure.

---

## 3. What the implementation adds

Two small, focused pieces, following the factory's standard pattern:

### Piece 1 — axe-core inside the QA test suite

- The QA agent adds automated accessibility scans to its Playwright specs for
  every slice that has user-facing pages.
- A violation (missing label, contrast failure, broken ARIA) = a **failed
  test** = the artifact **cannot promote** past the qa environment — the exact
  same "red test blocks promotion" rule that already governs functional
  defects. Real defects get a Jira Bug, like any other defect.

### Piece 2 — a Lighthouse audit per wave

- A new client script (`.claude/quality/lighthouse.ps1`) runs Lighthouse
  against the **qa environment** after the QA suite goes green, auditing the
  key public pages.
- Each category must meet a minimum score (the "budget"). Defaults are
  deliberately reasonable for a local cluster — accessibility 90, SEO 90,
  best-practices 80, performance 50 (local tunnels are slow; the score is
  tracked so regressions are visible, with a floor against disasters). Budgets
  are overridable per project.
- Below budget = gate failure, routed to the slice's developer like any other
  gate failure. Reports (HTML + JSON) are saved to the project's
  `.factory/quality/` folder and summarized on the project's Confluence
  "Test Run Results" page.
- If Lighthouse/Chrome is unavailable on the machine, the audit is **SKIPPED
  and reported** — never silently treated as a pass (the same policy as
  missing security scanners).

### What changes for a new project

Nothing extra to set up. The QA agent's instructions now include a11y scanning,
and the orchestrator runs the Lighthouse step automatically each wave. Opt-out
exists (`skip lighthouse`) for projects with no meaningful web surface.

---

## 4. What this does NOT do

Honest limits, so expectations are right:

- **Automated scans catch roughly 30–50% of accessibility issues** — the
  mechanical ones (contrast, labels, structure). They cannot judge whether the
  *experience* makes sense to a screen-reader user. They are a floor, not a
  substitute for human review.
- **Lighthouse performance scores on a local minikube tunnel are not
  production numbers.** They are useful as a *trend* (did this wave make the
  site 30 points slower?) rather than an absolute truth.
- Neither tool replaces the existing functional tests — they run alongside
  them, in the same pipeline stage.

---

*Related pages: "Software Factory - Complete Reference" (how the whole factory
works) and "Factory Enhancement Suggestions" (where this gate was proposed as
suggestion #1).*
