# Board

One Markdown file per card in `cards/`. The column is the `status` field in the frontmatter.
Render with `just board`; print a card with `just card M1-04`.

```
backlog → research → design → design-approval → implementation → testing → review → final-approval → done
                                    (Dakota)                                              (Dakota)
```

Rules:

- The orchestrator (main Claude Code session) is the only writer of files in this directory.
  Stage agents report in their hand-back; the orchestrator records the outcome on the card.
- `depends_on` cards must be `done` before a card leaves `design-approval`.
- Approvals are recorded under `approvals.design` / `approvals.final` with `by`, `date`, `note`.
- Every status change appends a dated line to the card's `## Log`.
- `blocked` is a parking column; the log says why and what unblocks it.
- On final approval the orchestrator merges the card branch with `--no-ff`, deletes the branch, and sets `done`.

Full workflow: `docs/working-methods.md`.
