---
id: M1-01
title: Scaffold monorepo, tooling, board, and agent pipeline
milestone: M1
status: done
depends_on: []
branch: null
approvals:
  design:
    by: Dakota
    date: 2026-09-26
    note: "Plan approved in chat: Node 24, Biome, file-based board, opus for all agents."
  final:
    by: Dakota
    date: 2026-09-26
    note: "Bootstrap card, built directly by the orchestrator; Dakota approved 'get started with those choices'."
created: 2026-09-26
updated: 2026-09-26
---
## Goal
A clean workspace every later card builds on: npm workspaces, strict TypeScript with project
references, Biome, Vitest, Docker Compose Postgres, justfile, `.env.example`, CLAUDE.md, this board
with a renderer, and the five pipeline agents.

## Acceptance criteria
- [x] `just check` passes (typecheck via `tsc -b`, Biome, Vitest) on the fresh workspace.
- [x] `just up` starts Postgres 17 with `justus` and `justus_test` databases.
- [x] `just board` renders the M1 cards; `just card M1-02` prints one.
- [x] Workspace packages resolve to sources without a build (proved by a cross-package test).
- [x] CLAUDE.md captures product context, stack, data-source facts, conventions, and the working method.
- [x] `.claude/agents/` defines researcher, designer, implementer, tester, reviewer.
- [x] Git initialised on `main` with the scaffold as the first commit.

## Research
Toolchain on this machine: Node 24.21, npm 11.19 (blocks install scripts by default), Docker engine
with standalone `docker-compose` 5.1 (no `docker compose` plugin), just 1.58, no `xh`/`semgrep`.

## Design
`docs/plan/milestone-1.md` (layout, tooling table) and `docs/working-methods.md`.

## Implementation log
- Installed: TypeScript 7.0 (native compiler; `tsc -b` works), Vitest 5, Biome 2.5, tsx 4, zod 4,
  yaml 2; package deps pre-installed to keep the lockfile stable across worktrees (drizzle-orm,
  drizzle-kit, pg, pino, commander, fast-xml-parser).
- `erasableSyntaxOnly` is on: no `enum`, no constructor parameter properties.
- Cross-package imports use the `development` export condition; Vitest config sets
  `resolve.conditions`, CLIs run with `node --conditions=development --import tsx`.
- Postgres is on host port 5433 to avoid clashing with a local install.

## Test report
`tools/board.test.ts` (parsing, ordering, gate markers) and two smoke tests; 8 tests green.

## Review
Self-reviewed by the orchestrator (bootstrap exception).

## Log
- 2026-09-26 created, built directly by the orchestrator, done.
