# Working methods (v0.2 — 2026-09-26)

Status: **adopted.** Dakota's decisions on 2026-09-26: gates after design and after review only;
file-based board; opus for design/implementation/review, sonnet for research/testing. Agent definitions live in
`.claude/agents/`, the board in `kanban/`.

## 1. The pipeline

Every unit of work is a **card**. A card moves through five agent stages in a fixed
order, with two human gates:

```
backlog → research → design → [GATE 1: design approval] → implementation → testing → review → [GATE 2: final approval] → done
```

| Stage           | Agent         | Produces                                                                                      | May touch                                              |
|-----------------|---------------|-----------------------------------------------------------------------------------------------|--------------------------------------------------------|
| research        | `researcher`  | Verified facts about APIs/data/code relevant to the card; gaps and risks. No decisions.        | `docs/research/**`, the card's *Research* section      |
| design          | `designer`    | Interfaces (TS types), data-model changes, module layout, error handling, test plan, AC map.  | `docs/design/**`, the card's *Design* section          |
| implementation  | `implementer` | Code + unit tests per the approved design, on the card's branch. Typecheck/lint/tests green.   | `packages/**` on the card branch; card *Implementation* |
| testing         | `tester`      | Independent acceptance + adversarial tests from the AC; defect list with repros.               | `**/*.test.ts`, fixtures; card *Test report*           |
| review          | `reviewer`    | Findings by severity (blocker/major/minor/nit), correctness first; verdict.                    | Read-only; card *Review* section                       |

"Research" is the stage you called *ingestion*: the agent ingests the outside world
(docs, live endpoints, existing code) so the designer works from verified facts, not memory.

**Gate 1 (after design).** The card sits in `design-approval` until you approve or request
changes. Nothing is implemented against an unapproved design.

**Gate 2 (after review).** The card sits in `final-approval` until you approve the branch for
merge (or send it back to implementation). You merge, or tell the orchestrator to merge.

**Page-card variant (agreed 2026-11-07, for Milestone 2 page templates and copy).** Research and design are one
combined note written by the designer (`docs/design/<card>.md`, with a short "verified facts" section in place of a
separate research document); gate 1 applies to that note; implementation, testing, review and gate 2 are unchanged.
Cards marked "P" in `docs/plan/milestone-2.md` use it. Wrong guesses on a template are cheap to fix and a real page
beats a document about one.

Loop-backs are normal: `testing → implementation` on defects, `review → implementation` on
findings, `design-approval → design` on requested changes. Each loop-back is logged on the card.

## 2. The orchestrator

The main Claude Code session is the orchestrator. It never does stage work itself; it:

1. Picks the next card(s) whose `depends_on` are all `done`.
2. Spawns the stage agent for each with a fixed prompt template plus the card path.
3. Moves the card's `status`, records the agent's hand-back on the card, and appends a log line.
   **The orchestrator is the only writer of `kanban/`**; agents report in their hand-back. This
   keeps card files out of branch merges.
4. Stops at gates and reports to you with a short summary and what to look at.
   Runs at most one database-backed test suite (`just check`, `just test`) against the shared Postgres server at a
   time, across all worktrees and agents: two concurrent suites deadlocked the per-database test lock on 2026-10-07
   and 2026-11-07 (M1-09 incident log). The orchestrator serialises agents' full runs explicitly.
5. Runs independent cards in parallel (one worktree per card), never two agents on one card.
6. Creates the worktree and branch (`card/<id>-<slug>`) before spawning the implementer, and when the card
   changes migrations, points the worktree's `.env` at its own test database (`justus_<id>_test`) so
   parallel cards on different migration levels do not break each other's suites; the tester
   and reviewer work in the same worktree; the orchestrator merges with `--no-ff` after final approval and
   deletes the branch.

Once the stage prompts are stable (after Milestone 1), the same pipeline can be codified as
a saved Workflow (`.claude/workflows/card-pipeline.js`) so a batch of approved cards runs
implementation → testing → review deterministically with live progress in `/workflows`.
Until then, the orchestrator drives it by hand so we can tune each stage's instructions.

## 3. The board

A file-based kanban lives in the repo at `kanban/`, so it is versioned, diffable, and
readable by humans and agents with the same tools.

```
kanban/
  README.md               # this workflow, condensed
  cards/
    M1-01-scaffold.md
    M1-02-schema.md
    ...
```

Each card is Markdown with YAML frontmatter; the column is the `status` field:

```yaml
---
id: M1-04
title: Congress.gov client and federal ingest
milestone: M1
status: backlog        # backlog | research | design | design-approval | implementation
                       # | testing | review | final-approval | done | blocked
depends_on: [M1-02, M1-03]
branch: null           # card/M1-04-congress-client once implementation starts
approvals:
  design: null         # { by, date, note }
  final: null
created: 2026-09-26
updated: 2026-09-26
---
## Goal
## Acceptance criteria
## Research
## Design
## Implementation log
## Test report
## Review
## Log
- 2026-09-26 created
```

`just board` renders the columns in the terminal (a ~60-line script under `tools/`), and
`just card M1-04` prints one card. Approving a gate is either editing the card's `approvals`
block or telling the orchestrator "approve M1-04 design"; the orchestrator records who/when.

Alternatives considered: **kanbn** (npm, markdown-backed CLI; similar, but adds a dependency
of uncertain maintenance) and **Vibe Kanban** (web UI purpose-built for driving coding agents;
strong, but its agents are separate CLI sessions rather than subagents of this one, and it
owns the worktree lifecycle). Recommendation: start file-based; graduate to Vibe Kanban only
if the terminal board becomes the bottleneck.

## 4. Agent definitions

Agents live in `.claude/agents/*.md` (Claude Code custom subagents), one per role, with a
role-specific system prompt, tool allowlist, and model:

| Agent         | Tools                                          | Model  | Notes                                                                 |
|---------------|------------------------------------------------|--------|-----------------------------------------------------------------------|
| `researcher`  | Read, Grep, Glob, Bash, WebFetch, WebSearch, Write | sonnet | Writes only under `docs/research/`. Labels facts *verified live* vs *from docs*. |
| `designer`    | Read, Grep, Glob, Bash, Write                   | opus | Writes only under `docs/design/`. Must list alternatives and open questions. |
| `implementer` | Read, Grep, Glob, Bash, Write, Edit             | opus | Works in the card worktree. Conventional commits. Runs `just check` before finishing. |
| `tester`      | Read, Grep, Glob, Bash, Write, Edit             | sonnet | Fresh context. May edit only test files and fixtures. Reads the design + AC, not the implementer's notes, before writing tests. |
| `reviewer`    | Read, Grep, Glob, Bash                          | opus | No edits. Reviews diff against design, CLAUDE.md conventions, idempotency, error handling; runs `semgrep scan` when available. |

The tester is deliberately independent of the implementer so misreadings of the design
surface as failing tests rather than as agreement.

## 5. Branching and merging

- `main` is always green (`just check` = typecheck + lint + tests).
- One branch per card: `card/<id>-<slug>`, in its own git worktree.
- Merge with a merge commit on final approval (`git merge --no-ff card/<id>-<slug>`); the merge commit's message
  is the card title in conventional-commit form, and `git log --first-parent main` reads as one entry per card.
  Delete the card branch immediately after merging; its commits live on in `main`'s history. (Milestone 1 used
  squash merges and kept the branches; those eight branches were archived as `archive/card/*` tags on 2026-10-03.)
- Migrations are additive within a milestone; destructive changes need their own card.

## 6. Definition of done per stage

- **research**: every claim has a URL or a reproduced command; gaps listed; no design language.
- **design**: interfaces typed; data-model deltas explicit; error taxonomy; test plan maps to each acceptance criterion; alternatives + open questions.
- **implementation**: design implemented without scope creep; unit tests for new logic; `just check` green; card log updated.
- **testing**: each acceptance criterion has at least one test; edge cases from the design covered; defects have repro steps; suite green or defects filed.
- **review**: findings ranked; each finding has a failure scenario; verdict recorded.

## 7. Decisions log

- 2026-09-26 — Gates: after design and after review only (Dakota).
- 2026-09-26 — Board: file-based in `kanban/` (Dakota).
- 2026-09-26 — Models: opus for every agent; swap if rate-limited (Dakota).
- 2026-09-26 — Rate-limited within two hours. Researcher and tester move to sonnet; designer, implementer, reviewer stay on opus (Dakota: "sonnet model swapping on less important steps"). The orchestrator passes an explicit model on every spawn: agents launched without one inherit the main session's model, which is what burned the first window.
- 2026-09-26 — Agents write their deliverable file early and fill it incrementally, and implementers commit after each unit, so a usage-limit kill loses minutes, not hours.
- 2026-09-26 — Card files are orchestrator-owned; agents never edit `kanban/` (orchestrator, to avoid merge conflicts).
- 2026-09-27 — Soft deletes are the project default (Dakota); hard deletes only where keeping data is not an option. Card M1-10 applies it to the loaders.
- 2026-10-02 — Milestone 1 complete. Pipeline tally: 9 cards, 2 design rounds and 2 review rounds per card on average, every card found at least one real defect in review or testing before merge (loader overwrite, deadlock, redaction leaks, rate-limiter hang, vanished-vote marking, lost-vote path). Per-card test databases and `.env` copies per worktree became standard after suites contended on one Postgres.
- 2026-10-03 — Merge rule changed (Dakota): `--no-ff` merge commits instead of squash, branch deleted on merge, so merged work shows as merged and nothing dangles. Milestone 1's eight squash-merged branches were archive-tagged (`archive/card/*`) and deleted.
- Open: may the tester fix trivially wrong tests it wrote, or only report? Current rule: report.
