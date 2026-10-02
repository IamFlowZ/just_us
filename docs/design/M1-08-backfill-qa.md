# M1-08 design — Backfill 2026 Indiana session and 119th Congress; QA report (v0.1 — 2026-09-30)

Status: **proposal, awaiting Gate 1.** Inputs: the card (goal, acceptance criteria and the follow-up list from the
M1-04…M1-07 reviews), the Implementation / Test report / Review sections of M1-04…M1-07, `docs/design/schema.md`,
`docs/design/M1-10-soft-deletes.md` §4.6–4.7, and `main` at `51de417`: every `TODO(M1-08)`, `federal/senate-step.ts`,
`federal/senate/**`, `federal/run-federal-ingest.ts`, `common/**`, `indiana/support/**`, `commands/*.ts`,
`packages/geo/src/cli.ts`, the justfile.

> **Hard date.** The production Indiana 2026 first sync must run **before Nov 4, 2026** (target: by Oct 16). From
> Nov 4 Open States `/people` returns the new roster, departing members' seats become unknown, and every 2026
> "Mr. Speaker" position stays undetermined (M1-06 review round 2). That sync needs only M1-06 code, which is on
> `main` today, so it does **not** wait for this card (§4.6.5, open question 1).

## 1. Context and scope

### 1.1 What this card delivers

Seven units, each its own commit series on `card/M1-08-backfill-qa`. The card's acceptance criteria are numbered
AC1–AC13 in card order (§8 lists them).

| Unit | Delivers | ACs |
|---|---|---|
| U1 Senate wiring | the production `SenateVotesStep`: crosswalk once, then every begun session newest first, inside the federal advisory lock, with `since`/`dryRun`, reports padded to `FederalRunCounts`; menu-loss guard fallback and `--max-vanished`/`--allow-stale-menu`; the menu's own `Last-Modified` stored per run | AC7, AC8, AC11 |
| U2 Consolidation | every `TODO(M1-08)` helper folded into one survivor (§1.4); `federal/senate/support/` and `indiana/support/` deleted; the documented deltas reconciled | AC7, AC10, AC12 |
| U3 Policies | watermark hold cap; withdrawn cosponsorships stop forcing refreshes; Clerk probe stops at the first failed roll; failure kinds per run; vote moves logged and counted; the `:undated` → dated 3-run test; Clerk backoff (conditional) | AC8, AC9, AC12, AC13 |
| U4 `qa` command | the report of §3.6 as text and `--json`, 19 checks with thresholds (§1.6), exit codes | AC1–AC3, AC8, AC10, AC12, AC13 |
| U5 Public surface | `packages/ingest/src/index.ts` (§3.7) | AC7 |
| U6 Backfill | the runbook (§4.6), the results in `docs/research/backfill-2026-09.md`, the M1-02 schema revisit, the re-run no-op proof, "fix what it surfaces" | AC1, AC2, AC4, AC5, AC6, AC13 |
| U7 Recipe re-check | `tools/justfile-arguments.integration.test.ts` (§1.5 P7) | AC7 |

Order of work: U2 first (everything else edits the survivors), then U3 and U1, then U4/U5/U7, then U6 on the
finished branch. U6 runs against real sources with the keys in `.env`; whoever runs it (the implementer in the
card worktree by default) commits the results document on the card branch.

### 1.2 Non-goals

- No new sources, scopes or steps; no scheduling (M5); no alerting hook (M1-12); no Indiana run-level lock (M1-09).
- No change to any natural key or content hash: stored rows must not churn (AC4). See §1.4 "content hash".
- No `legislator_aliases`, no tie-breaker columns. House votes keep `motion_kind` null (M1-04 never mapped it);
  recorded as a follow-up, not fixed here.
- QA never calls a source. M1-04 §9's "check House tallies against Clerk totals" becomes a database-only
  plausibility check (`house-vote-tallies`).
- M1-04's federal-domain modules stay in `federal/` (the placement rule in §1.4).
- This design does not decide the M1-02 deferred schema questions: the backfill measures, the results document
  recommends, Dakota decides at Gate 2 (§4.6.6).
- A `just backfill` recipe: not proposed (§4.6.7 justifies plain commands).

### 1.3 Schema changes

**S1 — migration `0002_ingest_runs_source_modified_at` (additive):**

```sql
alter table ingest_runs add column source_modified_at timestamptz;
-- The source's own last-modified instant for the scope's index document, as this run observed it:
-- the senate.gov vote menu's Last-Modified header ('senate:votes:{c}-{s}'), Open States
-- jurisdiction.latest_bill_update ('indiana:sessions'). Null for other scopes and for runs that saw none (a 304).
```

Why: the menu-loss guard's `stale-menu` check must compare a menu with the previous *menu*, not with the watermark,
which failed votes hold back (M1-05 review round 2). The same column gives QA upstream freshness for Indiana ("latest
source update seen"; the research requires freshness monitoring because one unknown result phrase stalls the whole
upstream Indiana scrape). Nullable, no backfill, no new index (reads go through `ingest_runs_scope_idx`). The
implementer adds the line to `docs/design/schema.md`, the Drizzle column to `packages/db/src/schema/operations.ts`,
generates the named migration, and extends the schema-conformance test.

**S2 — `ingest_runs.counts` shape (jsonb, no migration).** Three optional keys, written only when non-zero, so
existing count assertions and no-op runs are unchanged:

| Key | Meaning |
|---|---|
| `failedByKind` | `{ [kind]: n }`, sums to `failed`. Kind = an Indiana `BillFailureKind` (`load-conflict`, `record-schema`, …); else the error's `invariant`, else its `code`, else its type; plus `menu-lost-votes` (P5) and `identifier-conflict` (crosswalk) |
| `holdsExpired` | failed items whose watermark hold passed the cap (P1) |
| `votesMoved` | Indiana votes restored under a different bill (P6) |

`IngestRunCounts` in `@just-us/db` stays as it is; the ingest count interfaces extend it, as Indiana's
`apiRequests` already does.

### 1.4 Consolidation: which copy survives, which behaviour wins

**Placement rule.** A helper that more than one source family uses lives in `common/`. A helper of the federal family
(Congress.gov, House Clerk, senate.gov) lives in `federal/`, where M1-04 put it and under which `federal/senate/`
already sits. Moving M1-04's federal modules into `common/` would rewrite imports in about 40 approved files and put
Congress-only rules (bill types, the 20th-Amendment calendar) in a directory Indiana never imports. The TODOs ask for
one copy; this delivers one copy (§9 A2 records the literal reading).

| Copy deleted | Survivor | Delta | Winner and why |
|---|---|---|---|
| `federal/senate/support/eastern-time.ts` | `federal/eastern-time.ts` | M1-04 parses `HH:MM[:SS]` and validates dates by round trip; M1-05 adds `easternStartOfDay` and RangeError guards for an invalid `Date` or a non-finite instant | M1-04's module (a superset) plus `easternStartOfDay` and M1-05's guards (fail fast rather than format `NaN`) |
| `…/support/calendar.ts` | `federal/calendar.ts` | different code, same results: both `congressForDate` move Jan 1–2 of a convening year into the previous Congress; `congressEndDate` is `start(c + 1)` vs `start(c) + 2 years` (equal); `sessionsToIngest` identical. M1-05 adds `isLatestSession`, `isCongressSession`, `congressOrdinal` | M1-04's formulas (approved, byte-equal to the seed) plus `isLatestSession` and `isCongressSession`; `congressOrdinal` → `formatOrdinal` |
| `…/support/bill-types.ts` | `federal/bill-types.ts` | identical source ids, slugs, identifiers and web URLs (M1-05 round 2 aligned `source_url`); M1-05 adds `findBillTypeByDisplay`, `billChamber` | M1-04 plus the two lookups |
| `…/support/party.ts` | `federal/party.ts` | identical table and behaviour | M1-04. Indiana's `normalizePartyName` (case-insensitive, returns `{ party, recognized }` for issue counts) is a different contract and stays |
| `…/support/vote-option.ts` | `federal/mappers/vote-option.ts` | identical, Guilty / Not Guilty included | M1-04 |
| `…/support/motion-kind.ts`, Indiana's `MOTION_KINDS` | `common/motion-kind.ts` | M1-05's list lacks `conference_report`; Indiana's is a subset | the schema.md vocabulary (8 kinds); Indiana keeps `INDIANA_MOTION_KINDS … satisfies readonly MotionKind[]` |
| `…/support/content-hash.ts` | `common/content-hash.ts` | **canonical-JSON vs byte hashes:** Senate hashes the canonical JSON of the parsed document, House hashes the response bytes (`meta.bodySha256`), Indiana hashes a versioned canonical object | **each source keeps its hash.** `content_sha256` is only compared with the same row's previous value, so one algorithm buys nothing, and changing any would rewrite every stored vote of that source once, breaking AC4. The module keeps `canonicalJson`, `contentSha256`, `sha256HexOfText`; Indiana's hash switches its primitive to `sha256HexOfText` (byte-identical output) |
| `…/support/ingest-errors.ts` | `common/errors.ts` | **`SourceDataError` fields:** M1-04 `{ source, entity, key, problem, context?, cause? }`; M1-05 adds `invariant` and formats `…: ${invariant}: ${detail}`. `NoTrackedMembersError` and `SourceUnavailableError` differ only in wording | M1-04's classes plus an optional `invariant` (field and `context.invariant`), so both message formats stay byte-identical; `senateInvariantError` maps its `detail` to `problem`; the Senate passes its LIS-specific hint to `new NoTrackedMembersError(congress, hint)`. One class means one classifier recognises it |
| `…/support/watermark.ts`, `indiana/command/bills-watermark.ts` | `common/watermark.ts` | same semantics; M1-05 spreads into `Math.max(...)`, Indiana folds one seen and one hold | M1-04's reduce-based fold (no argument-count ceiling), plus the hold cap (P1) for all three callers |
| `…/support/ingest-run-store.ts`, `indiana/support/ingest-run-log.ts` | `common/ingest-run-store.ts`, `common/ingest-run-requests.ts` | (a) **`abandonStaleRuns` exact scope vs prefix.** (b) **null watermark:** M1-04 and Indiana read the latest succeeded run *that has* a watermark, M1-05 the latest succeeded run. (c) Indiana writes progress and API-request counts and keeps the meter-only `apiRequestsAfterStartDay` on finish; Indiana reads `lastSuccessfulRunStart`. (d) dry-run ids `dry-run` vs `dry-run:{scope}` | (a) prefix (M1-04): the federal family abandons by prefix under its lock; a caller closing one scope passes the full scope, and scopes are prefix-free (`senate:votes:{c}-{s}` ends in a one-digit session). (b) M1-04: skip succeeded rows without one. It is equivalent for Senate scopes (a fold with a non-null `previous` is never null, so once a scope has a watermark every later success has one) and safer in general. (c) every Indiana capability moves in; `finish` and `recordProgress` keep `apiRequestsAfterStartDay` for every scope (a no-op where nothing meters). (d) `dry-run:{scope}` |
| `…/support/process-item.ts` | `common/process-item.ts` | classifier: M1-04 follows `code` through any cause object, M1-05 only through `Error`s. Runner: M1-05's generic `processItem<T>` + `assertSourceAvailable` vs M1-04's federal `processItem` with `previous` and `holdWatermarkAt` | one classifier, M1-04's (a superset). The generic runner moves to `common/` with its type renamed `ProcessedItem<T>` (no clash with the federal `ItemResult`); the federal runner stays in `step-runner.ts` and uses the shared `trailingTransportFailures`. One log message: `ingest item failed` |
| `…/support/congress-session.ts` | `federal/congress-session.ts` (extracted from `federal-writer.ts`) | M1-04 upserts name, classification and dates (`ensureLegislativeSession`); M1-05 inserts if absent | M1-04: the values are computed facts (20th-Amendment dates, byte-equal to the seed), so re-asserting them is harmless and self-healing; M1-09's pending seed-vs-ingest question concerns Open States dates, not these. It takes an executor, so `loadSenateVote` keeps calling it inside the vote's transaction |
| `…/support/partial-bill.ts` | `common/ensure-partial-bill.ts` (`insertBillIfAbsent`) + `mapVoteLinkedPartialBill` | identical columns since M1-05 round 2 | M1-04's two functions |
| `…/support/federal-legislators.ts` | `loadLegislatorIdsByIdentifier(db, 'bioguide')` (what `FederalReader.legislatorIdsByBioguide` calls) | M1-05 reads `legislators.source_id`, M1-04 reads `legislator_identifiers` | M1-04: `legislator_identifiers` is the identity table, and the members step writes the bioguide row in the same transaction as the legislator, so both maps are equal |
| `…/support/tracked-state.ts`, `step-runner.ts`'s `TRACKED_STATE_CODE` | `common/tracked-state.ts` | identical | the product-scope constant; QA reads it too |
| `…/support/identifier-patterns.ts`, `congress-gov/schemas/common.ts`'s and `roll-call-vote-schema.ts`'s patterns | `federal/identifier-patterns.ts` | identical regexes | one module for `BIOGUIDE_ID_PATTERN` and `LIS_MEMBER_ID_PATTERN` |
| `DRY_RUN_SESSION_ID` ×3 (`store/dry-run-writer.ts`, `senate-votes-dependencies.ts`, `run-indiana-ingest.ts`) | `common/dry-run.ts` | identical nil UUID | with `DRY_RUN_ID_PREFIX` |
| run-error formatters ×3 (`describeErrorForRun`, `formatRunError`, Indiana's `describeRunError`) | `common/errors.ts` `describeErrorForRun` | same `${code ?? name}: ${message}`; M1-05 bounds it at 2,000 characters | M1-05's bound: a failed query's message can embed a payload |
| `federal/senate/step-report.ts` (`SenateStepReport<T>`) | `StepReport<T = FederalRunCounts>` in `step-runner.ts` | same shape apart from the counts type | one generic type |

Tests of deleted copies merge into the survivors' test files where they add cases (DST vectors, the January
rollover, cause chains); pure duplicates are deleted.

### 1.5 Policies settled here

**P1 — Watermark hold cap** (M1-04 and M1-05 reviews; with Indiana's fold consolidated, also M1-12's Indiana item).
A failed item holds its scope's watermark for at most `MAX_WATERMARK_HOLD_AGE_MS` = 7 days, measured from the run's
clock. An older hold expires: it no longer pulls the watermark back, the run logs `watermark hold expired` (warn,
with item keys and hold instants) and counts `holdsExpired`. What retries the item afterwards:

| Scope | Retry path after expiry |
|---|---|
| `senate:votes:*` | the weekly automatic full pass re-fetches every menu vote |
| `indiana:bills:*` | the weekly `--full` rescan (M5 schedules it) |
| `federal:votes:*` (House) | unordered lists are walked whole every run, so the vote is retried anyway |
| `federal:bills:*` | the update feed lists the bill again when it next changes; after a fix, an operator runs `--since <hold date>` (QA's `expired-watermark-holds` warns and names the scope) |

Why 7 days: it is the Senate full-pass interval (`REFRESH_INTERVAL_DAYS`), the planned Indiana `--full` cadence and
the weekly digest cadence. A failure older than a week is a defect to fix, not an outage to wait out, and the cap
bounds every incremental window at about 8 days. An explicit `--since` older than the cap re-covers old items once;
if they fail again their holds expire at once and are reported, not held.

The cap only stops a *known* item from widening the window. Items never stored are retried by their step on every run
whatever the watermark: a Senate vote that failed is still "new" (menu minus known), and federal discovery re-lists
every member list. On a first bulk or full run of a closed session, failed Indiana bills are usually older than the cap,
so they are reported (`holdsExpired`, `failedByKind`) and retried by the next `--full`, which the runbook runs (I-5).

**P2 — Withdrawn cosponsorships** (M1-04 review, `federal-reader.ts:220`). `hydratedIndianaPairs` counts a live
sponsorship whether or not it is withdrawn, so a member's cosponsored list that still shows a withdrawn bill no
longer forces a refresh on every run. A rejoin changes the bill's `updateDate`, so the update feed refreshes the bill
(M1-04 §4.3 already relies on the feed for cosponsor changes) and the rejoin gets its own
`cosponsor:{bioguide}:{date}` row.

**P3 — Clerk probe** (M1-04 review round 2). The probe stops at the first roll it cannot load, whatever the failure:
a miss, a thrown item-class error (an `HttpSchemaMismatchError`, say) or a transport failure after retries. Only a
404 means "past the newest roll call". The step is already `failed` (its list failed), so the watermark stays and
the next run probes again.

**P4 — Clerk-sourced votes** (M1-04 review round 2). QA counts live House votes whose `source_updated_at` is null,
per session. The backoff is implemented **only if** the backfill's QA shows more than 25 in a session (check
`clerk-sourced-votes`); otherwise the results document records the observed count and the decision. The backoff: a
Clerk-sourced stored vote counts as known-unchanged unless the house-vote list's `updateDate` is later than the row's
`updated_at` (house-vote changed since we loaded the Clerk copy). It is stateless, uses existing columns, costs no
request for a stable row, and loses nothing: the Clerk copy carries the same question, result, counts and positions
(M1-04's roll-100 test).

**P5 — Menu-loss guard** (M1-05 review round 2).
1. A refused menu no longer fails the session. The run falls back to a non-marking incremental plan over the menu it
   already fetched (new numbers plus the since window), marks nothing, records the refusal as one failed item of
   kind `menu-lost-votes` (exit 3), and finishes `succeeded` with a non-null `since`. It is therefore not a full
   pass, and the next run attempts the full pass again. New votes keep flowing; vanished votes stay live until an
   operator resolves the refusal.
2. One-run overrides on `ingest federal`: `--max-vanished <n>` and `--allow-stale-menu`. `empty-menu` has no override:
   an empty menu is never legitimate.
3. `stale-menu` compares the menu's `Last-Modified` header with the last *trusted* menu's (`source_modified_at`,
   S1), never with the watermark and never with the `Date` header. A trusted menu was fetched (200) and not refused
   as empty or stale. With no stored value (a scope's first run after
   the migration) the stale check is skipped; the other two still apply. A menu refused as empty or stale advances
   neither the watermark nor the stored `Last-Modified`, so it can never weaken the next comparison; a menu refused
   only for too many vanished votes is genuine and newer, so its timestamps count (§4.2 steps 7–8).

**P6 — Failure kinds and vote moves** (M1-06 review round 2). Every run writes `failedByKind` (S2). The Indiana loader
detects an incoming vote key that exists *removed* under another bill (the only case in which it may take the vote
over), logs `Vote moved between bills` (warn: key, from, to) and counts `votesMoved`. A key that is *live* under
another bill stays a `load-conflict`, as today.

**P7 — Positional arguments** (M1-07 review). Verified live on 2026-09-30 with just 1.58.0 by overriding the
`node_ts` variable with an argv printer: `just --set node_ts "node -e '…' --" ingest indiana --bill "HB 1065"`
delivers `["packages/ingest/src/cli.ts","indiana","--bill","HB 1065"]`, and `qa --json "two words"`, `board "a b"`
and `card "M1 08"` each arrive as one word per quoted argument. No recipe needs a change; U7 turns the check into a
test. Also verified: values from `.env` never override a variable already set in the shell, so
`DATABASE_URL=… just ingest …` targets another database (§4.6.5).

### 1.6 Thresholds (the QA checks)

`fail` makes `just qa` exit 3 and blocks the backfill sign-off; `warn` is reported and must be explained in the
results document. Constants live in `qa/qa-thresholds.ts`.

| Check id | Rule | Severity | Rationale |
|---|---|---|---|
| `indiana-voters-resolved` | unresolved live Indiana positions (under live votes) ≤ **0.5 %** of all of them | fail | 2026 has 689 roll calls (bulk export, M1-06), ≈ 52,000 positions. Upstream links most voters by person id; M1-06 resolves the rest through `other_names` and the Speaker by elimination, so the expected residual is a few dozen. One systematically missed member (≈ 350 House roll calls ≈ 0.7 %) must fail |
| `indiana-voter-name-concentration` | no unresolved (session, chamber, printed name) on more than **10** live votes | fail | a name missed on more than a week of floor votes is a matching gap that makes one legislator's record visibly incomplete, not noise |
| `indiana-sponsors-resolved` | unresolved live Indiana sponsorships ≤ **0.5 %** | fail | sponsorships carry Open States person ids, so misses are rarer than for votes |
| `presiding-officer` | ≤ 1 legislator credited as "Mr./Madam Speaker" per Indiana session and chamber, and no unresolved Speaker position | warn | a mid-session Speaker change is legitimate but must be checked by hand; unresolved 2026 Speaker positions become unfixable after Nov 4 |
| `indiana-roster` | 100 House + 50 Senate districts each with exactly one current holder | fail if a district has two, warn on a vacancy | AC1's 150 legislators; an overfull district is a term bug |
| `indiana-votes-have-positions` | every live Indiana vote has ≥ 1 live position; position count = the vote's counted total | fail on a vote without positions, warn on count mismatches | AC1 "every floor roll call with positions"; mismatches come from upstream PDF parsing (M1-06 counts them) |
| `federal-delegation` | 9 House + 2 Senate members with a live `congress:{current}` term | fail if more, warn if fewer | AC2's 11 members; fewer is a vacancy |
| `federal-people-resolved` | **0** unresolved live federal positions and sponsorships | fail | Indiana-only rows keyed by bioguide / LIS ids (Dakota, M1-04/M1-05 gate 1): every null is a crosswalk or members gap; M1-05's AC "all Indiana senator positions resolve" |
| `federal-delegation-positions` | each live federal vote has as many Indiana positions as Indiana members of that chamber holding a live term on `voted_on` | fail | AC2 "with Indiana positions" |
| `federal-partial-bills` | 0 partial federal bills with a live Indiana sponsorship or a live vote | warn | a hydration backlog, not wrong data (M1-04 allows partial rows); the backfill's `--hydrate all` should clear it |
| `votes-without-bills` | 0 live Indiana votes without a bill; federal counted by motion kind | fail (Indiana only) | Indiana votes always belong to a bill; Senate nominations and cloture legitimately have none (AC2) |
| `house-vote-tallies` | every live House vote's yes + no + present + not voting ≥ **400** | warn | M1-04 §9: counts are summed from `/members`, so a truncated results array undercounts; 435 seats minus vacancies stays above 420 |
| `clerk-sourced-votes` | ≤ **25** Clerk-sourced live House votes per session | warn | each costs 2 requests on every run; above 25, implement P4's backoff |
| `identifier-conflicts` | every tracked federal member has `bioguide`, every tracked senator `lis`; no Indiana person-id conflict; no federal-scheme identifier on a state legislator; the latest crosswalk run planned around 0 conflicts | fail for a missing required identifier, else warn | M1-05 review: QA lists identifier conflicts; a senator without `lis` leaves every Senate position unresolved |
| `latest-runs-succeeded` | the latest run of every (source, scope) succeeded | fail | a failed or quota-stopped scope is stale until rerun |
| `failed-items` | the latest run of every scope has `failed` = 0 | warn | per kind via `failedByKind` (M1-06 round 2) |
| `expired-watermark-holds` | the latest run of every scope has `holdsExpired` = 0 | warn | P1: an expired hold needs an operator `--since` after the fix |
| `no-stale-running-runs` | no `running` row older than **6 h** | warn | the longest run (`--hydrate all`) takes about 2.5 h; Indiana has no abandonment (M1-09) |
| `indiana-votes-moved` | Σ `votesMoved` over all Indiana runs = 0 | warn | M1-06 round 2: a move must be looked at |

Backfill sign-off: every `fail` check passes and every `warn` is explained in the results document.

## 2. Module layout

QA is a reader, not an ingest: its sections are SQL readers that return typed rows (the "client" edge),
`evaluate-qa-checks.ts` and `render-qa-report.ts` are the pure core, and `commands/qa.ts` is the command edge.

```
packages/db
  src/schema/operations.ts                          + sourceModifiedAt (S1)
  drizzle/0002_ingest_runs_source_modified_at.sql   generated, named (S1)
  src/schema/schema-conformance.acceptance.integration.test.ts   + the column
docs/design/schema.md                               + the column line (S1)

packages/ingest/src
  index.ts                                    public surface (§3.7)
  common/
    errors.ts                                 SourceDataError.invariant; NoTrackedMembersError hint; bounded describeErrorForRun
    process-item.ts                           NEW home: generic processItem, assertSourceAvailable, trailingTransportFailures
    ingest-run-store.ts                       consolidated store (§3.2)
    ingest-run-requests.ts                    NEW: recordIngestRunApiRequests, sumApiRequestsSince (moved from Indiana)
    watermark.ts                              + MAX_WATERMARK_HOLD_AGE_MS, partitionWatermarkHolds (P1)
    failure-kinds.ts                          NEW: failureKindOf, countFailureKinds (S2)
    content-hash.ts                           NEW home: canonicalJson, contentSha256, sha256HexOfText
    motion-kind.ts                            NEW: schema.md motion_kind vocabulary
    dry-run.ts                                NEW: DRY_RUN_SESSION_ID, DRY_RUN_ID_PREFIX
    tracked-state.ts                          NEW: TRACKED_STATE_CODE
    item-results.ts                           FederalRunCounts + failedByKind/holdsExpired; tallyCounts
  federal/
    congress-session.ts                       NEW (extracted): congressSessionRow, ensureCongressSession(executor, c), findCongressSessionId
    identifier-patterns.ts                    NEW: BIOGUIDE_ID_PATTERN, LIS_MEMBER_ID_PATTERN
    eastern-time.ts | calendar.ts | bill-types.ts    + the M1-05-only functions (§1.4)
    federal-options.ts                        + maxVanishedVotes, allowStaleMenu
    senate-step.ts                            contract only: stub removed, doc example rewritten
    steps/step-runner.ts                      StepReport<T>; runStep hold cap and failure kinds
    steps/house-votes-step.ts                 P3 (and P4 if triggered)
    store/federal-reader.ts                   P2 (and StoredVote.updatedAt if P4 is triggered)
    store/federal-writer.ts | dry-run-writer.ts      use congress-session.ts and dry-run.ts
    testing/federal-harness.ts                + noSenateVotesStep (tests without Senate traffic)
    senate/
      menu-loss-guard.ts                      findMenuLoss: typed result, like-with-like stale check, allowStaleMenu
      senate-votes-session.ts                 P5 fallback, source_modified_at, hold cap, failure kinds
      senate-votes-step.ts                    + runSenateVotesForCongress
      senate-votes-federal-step.ts            NEW: senateVotesStep (the seam adapter), toFederalStepReport
      senate-votes-dependencies.ts            built on the survivors
      step-report.ts                          DELETED (→ StepReport<T>, describeErrorForRun)
      support/                                DELETED (16 modules and their tests)
  crosswalk/legislator-crosswalk.ts           failedByKind { identifier-conflict }
  indiana/
    support/                                  DELETED
    command/bills-watermark.ts                DELETED (→ common/watermark.ts)
    command/ingest-context.ts                 begin/progress/finish over the common store
    command/sessions-step.ts                  source_modified_at = latest_bill_update
    command/bills-step.ts                     hold cap, failedByKind, votesMoved
    command/run-indiana-ingest.ts             DRY_RUN_SESSION_ID from common/dry-run.ts
    load/load-bill-bundle.ts                  movedVotes (P6)
    map/motion-kind.ts                        INDIANA_MOTION_KINDS ⊂ MOTION_KINDS
    map/content-hash.ts                       sha256HexOfText primitive (same bytes)
  qa/
    qa-report.ts                              NEW: report types, schema version, check ids
    qa-thresholds.ts                          NEW: QA_THRESHOLDS (§1.6)
    parse-ingest-scope.ts                     NEW: scope string → IngestScopeRef
    collect-qa-report.ts                      NEW: one read-only snapshot transaction over the sections
    sections/table-counts.ts                  NEW: per-table total / removed / hidden / digest
    sections/sessions-and-roster.ts           NEW: sessions (bulk CSV URL), Indiana seats, federal delegation
    sections/bills.ts                         NEW: per (level, source, session, type): partial, without live versions, linked
    sections/votes.ts                         NEW: per (source, chamber, session): without bills, positions, mismatches, Clerk, tallies
    sections/unresolved.ts                    NEW: unresolved voter and sponsor names, rates
    sections/presiding-officer.ts             NEW: "Mr. Speaker" credits per session and chamber
    sections/removals.ts                      NEW: removed rows split into superseded (re-keys) and vanished
    sections/identity.ts                      NEW: person-id conflicts, missing identifiers, cross-level ids, crosswalk conflicts
    sections/ingest-runs.ts                   NEW: per (source, scope) run state, watermarks, freshness, counts
    evaluate-qa-checks.ts                     NEW: pure, report → checks
    render-qa-report.ts                       NEW: pure text renderer
  commands/qa.ts                              replaces the stub: --json, exit codes
tools/justfile-arguments.integration.test.ts  NEW (U7)
docs/research/backfill-2026-09.md             NEW (U6)
```

## 3. Public interfaces

Signatures are the contract; bodies are the implementer's. Every exported function has an explicit return type and
JSDoc; no `enum`, no parameter properties; `.js` relative imports.

### 3.1 `common/watermark.ts` (additions)

```ts
/** A failed item holds its scope's watermark at most this long (P1). */
export const MAX_WATERMARK_HOLD_AGE_MS = 7 * 86_400_000;

/** A failed item's claim on the watermark. */
export interface WatermarkHold {
  /** The item key, for the log: '119-hr-5103', '119-2-00244', 'ocd-bill/…'. */
  readonly key: string;
  /** The instant the next default window must still cover. */
  readonly at: Date;
}

/** Holds split by age. */
export interface PartitionedWatermarkHolds {
  readonly active: readonly WatermarkHold[];
  readonly expired: readonly WatermarkHold[];
}

/**
 * Pure. A hold at or after `now − maxAgeMs` stays active; an older one expires: it no longer pulls the watermark
 * back, and the caller logs it and counts `holdsExpired`. Order within each list is the input order.
 * @throws RangeError when `now` is an invalid Date or `maxAgeMs` is not a positive safe integer.
 */
export function partitionWatermarkHolds(
  holds: readonly WatermarkHold[],
  now: Date,
  maxAgeMs?: number,
): PartitionedWatermarkHolds;
```

`resolveSince` and `foldWatermark` keep their signatures; callers pass `active.map((hold) => hold.at)` as `holds`.

### 3.2 `common/ingest-run-store.ts` and `common/ingest-run-requests.ts`

```ts
/** How a run ended. */
export interface IngestRunFinish {
  readonly status: 'succeeded' | 'failed';
  readonly counts: IngestRunCounts;
  /** Null for a failed run: a failure never advances the default `--since`. */
  readonly watermark: Date | null;
  readonly error: string | null;
  /** The window actually used, when it differs from the one the run started with (P5's fallback). Omitted: unchanged. */
  readonly since?: Date | null | undefined;
  /** ingest_runs.source_modified_at (S1). Omitted: null. */
  readonly sourceModifiedAt?: Date | null | undefined;
}

/** Reads and writes ingest_runs; one implementation for every command. */
export interface IngestRunStore {
  /** Watermark of the latest succeeded run of (source, scope) that has one. */
  readonly lastSuccessfulWatermark: (source: SourceSystem, scope: string) => Promise<Date | null>;
  /** started_at of the latest succeeded run of (source, scope) whose since is null (a full pass). */
  readonly lastSuccessfulFullPass: (source: SourceSystem, scope: string) => Promise<Date | null>;
  /** started_at of the latest succeeded run of (source, scope) (Indiana people's P). */
  readonly lastSuccessfulRunStart: (source: SourceSystem, scope: string) => Promise<Date | null>;
  /** source_modified_at of the latest succeeded run of (source, scope) that has one (P5). */
  readonly lastSuccessfulSourceModifiedAt: (source: SourceSystem, scope: string) => Promise<Date | null>;
  /** Opens a `running` row stamped by the store's clock; returns its id. */
  readonly start: (input: {
    readonly source: SourceSystem;
    readonly scope: string;
    readonly since: Date | undefined;
  }) => Promise<string>;
  /** Replaces the counts between items, never inside an item's transaction; keeps apiRequestsAfterStartDay. */
  readonly recordProgress: (runId: string, counts: IngestRunCounts) => Promise<void>;
  /** Keeps apiRequestsAfterStartDay. @throws Error when the row is missing. */
  readonly finish: (runId: string, result: IngestRunFinish) => Promise<void>;
  /**
   * `running` rows of `source` whose scope starts with `scopePrefix` become failed / 'abandoned'. Call only while
   * holding the family's advisory lock. Pass a full scope to close one scope (scopes are prefix-free).
   */
  readonly abandonStaleRuns: (source: SourceSystem, scopePrefix: string) => Promise<number>;
}

/** The database store; timestamps come from `clock`. */
export function createIngestRunStore(db: DatabaseExecutor, clock: Pick<Clock, 'now'>): IngestRunStore;
/** Reads like the database store and writes nothing; ids are `dry-run:{scope}`. */
export function createDryRunIngestRunStore(db: DatabaseExecutor): IngestRunStore;
```

`common/ingest-run-requests.ts` moves Indiana's two metering functions unchanged:

```ts
/** Sets counts.apiRequests (and apiRequestsAfterStartDay once the run crossed midnight UTC), keeping the rest. */
export function recordIngestRunApiRequests(
  executor: DatabaseExecutor,
  runId: string,
  apiRequests: number,
  apiRequestsAfterStartDay?: number,
): Promise<void>;
/** Requests of `source` spent since `since` (a UTC midnight), whatever the runs' status. */
export function sumApiRequestsSince(executor: DatabaseExecutor, source: SourceSystem, since: Date): Promise<number>;
```

Indiana keeps its `beginStepRun` / `recordStepProgress` / `finishStepRun` wrappers in `ingest-context.ts` (a dry run
never calls the store and reports `runId` null, as today); they now call the common database store.

### 3.3 `common/errors.ts`, `common/failure-kinds.ts`, `common/process-item.ts`

```ts
/** Constructor input of SourceDataError. */
export interface SourceDataErrorInput {
  readonly source: SourceDataSource;
  readonly entity: SourceDataEntity;
  /** The item: '119-hr-1234', 'B001299', '119-2-00244', 'menu 119-2'. */
  readonly key: string;
  /** What is wrong, without source values that could be personal data. */
  readonly problem: string;
  /** The broken invariant ('tally-mismatch', 'menu-unavailable', …); also context.invariant. */
  readonly invariant?: string | undefined;
  readonly context?: Readonly<Record<string, unknown>> | undefined;
  readonly cause?: unknown;
}

/**
 * Message `${source} ${entity} ${key}: ${invariant}: ${problem}` with an invariant (M1-05's format), else
 * `${source} ${entity} ${key}: ${problem}` (M1-04's). Fails one item (classifyItemError → 'item').
 */
export class SourceDataError extends JustUsError<typeof INGEST_ERROR_CODES.INGEST_SOURCE_DATA> {
  readonly source: SourceDataSource;
  readonly entity: SourceDataEntity;
  readonly key: string;
  readonly invariant: string | undefined;
  constructor(input: SourceDataErrorInput);
}

/** ingest_runs.error is bounded: a failed query's message can embed a whole payload. */
export const MAX_RUN_ERROR_LENGTH = 2_000;
/** `${code ?? name}: ${message}`, at most MAX_RUN_ERROR_LENGTH characters (ellipsis when cut). */
export function describeErrorForRun(error: unknown): string;
```

```ts
// common/failure-kinds.ts
/** Failure kinds a step records itself; every other kind comes from the error (failureKindOf). */
export const RECORDED_FAILURE_KINDS = {
  menuLostVotes: 'menu-lost-votes',
  identifierConflict: 'identifier-conflict',
} as const;

/** context.invariant if it is a string, else code, else type: 'tally-mismatch' | 'HTTP_SCHEMA_MISMATCH' | 'TypeError'. */
export function failureKindOf(error: SerializedError): string;

/** Pure. kinds → { kind: n } with keys sorted; undefined for no kinds, so the counts key is omitted. */
export function countFailureKinds(kinds: readonly string[]): Readonly<Record<string, number>> | undefined;
```

```ts
// common/process-item.ts (moved from federal/senate/support, classifier from errors.ts)
export const CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT = 5;

/** A unit of work that did not complete; counted and logged, never swallowed. */
export interface FailedItem {
  readonly kind: 'failed';
  readonly key: string;
  readonly error: SerializedError;
  readonly transport: boolean;
  /** The thrown value, kept as the cause of a SourceUnavailableError. */
  readonly cause: unknown;
}

/** An outcome with its key, or a failure. */
export type ProcessedItem<TOutcome extends { readonly kind: string }> =
  | (TOutcome & { readonly key: string })
  | FailedItem;

/** Length of the run of transport failures at the end of `results` (works for federal ItemResult too). */
export function trailingTransportFailures(results: readonly { readonly kind: string }[]): number;
/** @throws SourceUnavailableError once the results end in CONSECUTIVE_TRANSPORT_FAILURES_BEFORE_ABORT transport failures. */
export function assertSourceAvailable(results: readonly { readonly kind: string }[]): void;
/** 'item' and 'transport' throws become a FailedItem logged as `ingest item failed`; 'fatal' is rethrown. */
export function processItem<TOutcome extends { readonly kind: string }>(input: {
  readonly key: string;
  readonly logger: Logger;
  readonly run: () => Promise<TOutcome>;
}): Promise<ProcessedItem<TOutcome>>;
```

### 3.4 Federal options, the Senate guard, session, step and seam adapter

```ts
// federal/federal-options.ts (FederalIngestOptions gains two optional fields; existing literals still compile)
export interface FederalIngestOptions {
  readonly congress: number;
  readonly explicitSince: Date | undefined;
  readonly only: FederalStep | undefined;
  readonly hydrationBudget: number;
  readonly dryRun: boolean;
  /** --max-vanished <n>: most stored Senate votes one full pass may mark removed (default 5). */
  readonly maxVanishedVotes?: number | undefined;
  /** --allow-stale-menu: accept a Senate menu older than the last trusted one. */
  readonly allowStaleMenu?: boolean | undefined;
}
```

Both flags are validated with the others before any I/O: `--max-vanished` must be a non-negative integer; both
need the votes step (`--only` absent or `votes`), as `--hydrate` needs the bills step.

```ts
// federal/senate/menu-loss-guard.ts
/** What the guard compares; the session has all of it before any detail is fetched. */
export interface MenuLossCheck {
  /** 'menu 119-2'. */
  readonly key: string;
  readonly menu: SenateVoteMenu;
  readonly storedLiveVotes: number;
  /** The plan's knownMissingFromMenu (empty when incremental). */
  readonly vanishedVoteNumbers: readonly number[];
  /** This menu's Last-Modified header (never the Date header); null when absent. */
  readonly menuLastModified: Date | null;
  /** The last trusted menu's Last-Modified (lastSuccessfulSourceModifiedAt); null skips the stale check. */
  readonly previousMenuLastModified: Date | null;
  /** A non-negative integer; normally MAX_VANISHED_VOTES_PER_FULL_PASS, raised by --max-vanished. */
  readonly maxVanishedVotes: number;
  /** --allow-stale-menu: skip the stale check for this run. */
  readonly allowStaleMenu: boolean;
}

/** Why a fetched menu may not drive a full pass. */
export interface MenuLossRefusal {
  readonly reason: MenuLossReason; // 'empty-menu' | 'stale-menu' | 'too-many-vanished' (unchanged)
  /** Log-safe sentence ending '; nothing was marked removed'. */
  readonly detail: string;
  /** The fields today's SourceDataError context carries (counts, the first 10 vanished numbers, both instants). */
  readonly context: Readonly<Record<string, unknown>>;
}

/**
 * Pure. Same checks in the same order as today's assertMenuKeepsStoredVotes, returned instead of thrown.
 * @throws RangeError when maxVanishedVotes is not a non-negative integer (a programmer error).
 */
export function findMenuLoss(check: MenuLossCheck): MenuLossRefusal | null;
```

```ts
// federal/senate/senate-votes-session.ts
export interface SenateVotesSessionOptions {
  readonly congress: number;
  readonly session: CongressSession;
  readonly since?: Date | undefined;
  readonly refresh?: boolean | undefined;
  readonly maxVanishedVotesPerFullPass?: number | undefined;
  readonly allowStaleMenu?: boolean | undefined;
}

/** SenateVotesRunCounts gains the two optional S2 keys. */
export interface SenateVotesRunCounts extends IngestRunCounts {
  // fetched, inserted, updated, unchanged, restored, removed, skipped, failed, unresolved, billsCreated, relinked
  readonly failedByKind?: Readonly<Record<string, number>>;
  readonly holdsExpired?: number;
}

/** The menu's Last-Modified header only (guard and source_modified_at); menuServerTimestamps keeps the Date fallback for the watermark. */
export function menuLastModified(meta: HttpResponseMeta): Date | null;

/** One session run (§4.2). Returns a failed report rather than throwing for source or item failures. */
export function runSenateVotesSession(
  deps: SenateVotesDependencies,
  options: SenateVotesSessionOptions,
): Promise<StepReport<SenateVotesRunCounts>>;
```

```ts
// federal/senate/senate-votes-step.ts (runSenateVotesStep, one session, stays for the step harness and dev use)
export interface SenateCongressOptions {
  readonly congress: number;
  readonly since?: Date | undefined;
  readonly maxVanishedVotesPerFullPass?: number | undefined;
  readonly allowStaleMenu?: boolean | undefined;
}

export interface SenateCongressOutcome {
  /** 'federal:identifiers', run once. */
  readonly crosswalk: StepReport<CrosswalkRunCounts>;
  /** One per begun session, newest first: 119-2, then 119-1. */
  readonly sessions: readonly StepReport<SenateVotesRunCounts>[];
}

/**
 * The crosswalk once, then runSenateVotesSession for every session of sessionsToIngest(congress, now), newest
 * first (the session that matters for digests is done before the closed one). A crosswalk failure does not stop
 * the sessions: they resolve against the identifiers already stored. The caller holds the federal advisory lock.
 * Never throws for source or item failures.
 * @throws RangeError for invalid options.
 */
export function runSenateVotesForCongress(
  deps: SenateVotesDependencies,
  options: SenateCongressOptions,
): Promise<SenateCongressOutcome>;
```

```ts
// federal/senate/senate-votes-dependencies.ts (shape kept; built on the survivors)
export interface SenateVotesDependencies {
  readonly senateGov: SenateGovClient;
  readonly congressLegislators: CongressLegislatorsClient;
  readonly federalReader: Pick<FederalReader, 'legislatorIdsByBioguide'>;
  readonly federalWriter: Pick<FederalWriter, 'ensureCongressSession'>;
  readonly reader: SenateVotesReader;
  readonly writer: SenateVotesWriter;
  readonly runs: IngestRunStore; // common/ingest-run-store.ts
  readonly clock: Clock;
  readonly logger: Logger;
}
/** federalReader = loadLegislatorIdsByIdentifier(db, 'bioguide'); federalWriter = congress-session.ts (dry run: find, else DRY_RUN_SESSION_ID); runs = common store. */
export function createSenateVotesDependencies(
  context: SenateVotesContext, // { db, http, logger, clock }: unchanged
  options: { readonly dryRun: boolean },
): SenateVotesDependencies;
```

```ts
// federal/senate/senate-votes-federal-step.ts (NEW): the seam adapter
/**
 * The production SenateVotesStep. Builds the Senate dependencies from the seam context ({ db: database, http,
 * logger: dependencies.logger, clock: dependencies.clock }, dryRun from options), runs runSenateVotesForCongress
 * with explicitSince / maxVanishedVotes / allowStaleMenu, and returns [crosswalk, ...sessions] as federal reports.
 * Runs inside runFederalIngest's advisory lock (none in a dry run).
 */
export const senateVotesStep: SenateVotesStep;

/** Pure. Pads counts to FederalRunCounts (absent counters 0); relinked stays in ingest_runs only; status, since, watermark, error, failedByKind and holdsExpired are kept. */
export function toFederalStepReport(report: StepReport<IngestRunCounts & { readonly failed: number }>): StepReport;
```

`federal/senate-step.ts` keeps `SenateVotesStep`, `FederalVotesContext`, `StepOutcome` and `EMPTY_STEP_OUTCOME`;
`notWiredSenateVotesStep` and `SENATE_VOTES_NOT_WIRED_MESSAGE` (and their acceptance test) are deleted, the header
example is rewritten to point at `senate-votes-federal-step.ts`, and `commands/federal.ts` defaults to
`senateVotesStep`. Tests that want no Senate traffic inject `noSenateVotesStep` from `federal/testing/federal-harness.ts`
(`() => Promise.resolve(EMPTY_STEP_OUTCOME)`).

### 3.5 Federal steps and Indiana

```ts
// federal/steps/step-runner.ts
/** One step's result; generic so Senate and crosswalk reports share the type. */
export interface StepReport<
  TCounts extends IngestRunCounts & { readonly failed: number } = FederalRunCounts,
> {
  readonly scope: string;
  readonly status: 'succeeded' | 'failed';
  readonly since: Date | undefined;
  readonly counts: TCounts;
  readonly watermark: Date | null;
  readonly error: SerializedError | null;
}
// runStep's deps gain `clock`. It partitions the failed results' holds (key, holdWatermarkAt) at clock.now(),
// folds the active ones, logs the expired ones and adds counts.holdsExpired; tallyCounts adds failedByKind.

// common/item-results.ts
export interface FederalRunCounts extends IngestRunCounts {
  // the 15 existing counters
  readonly failedByKind?: Readonly<Record<string, number>>;
  readonly holdsExpired?: number;
}
```

```ts
// indiana/load/load-bill-bundle.ts
/** An incoming vote key that was removed under another bill and is restored under this one (P6). */
export interface MovedVote {
  readonly voteKey: string;
  /** The other bill's source id; null if that vote had no bill. */
  readonly fromBillSourceId: string | null;
}
export interface BillLoadOutcome {
  // existing fields
  readonly movedVotes: readonly MovedVote[];
}

// indiana/command/indiana-report.ts
export interface IndianaBillsRunCounts extends IngestRunCounts {
  // existing counters
  readonly votesMoved?: number;
  readonly failedByKind?: Readonly<Record<string, number>>;
  readonly holdsExpired?: number;
}
```

### 3.6 QA

```ts
// qa/qa-report.ts
export const QA_REPORT_SCHEMA_VERSION = 1 as const;

export const QA_CHECK_STATUSES = ['pass', 'warn', 'fail'] as const;
export type QaCheckStatus = (typeof QA_CHECK_STATUSES)[number];

/** Report order: run health first, then Indiana, then federal. */
export const QA_CHECK_IDS = [
  'latest-runs-succeeded',
  'no-stale-running-runs',
  'failed-items',
  'expired-watermark-holds',
  'indiana-roster',
  'indiana-votes-have-positions',
  'indiana-voters-resolved',
  'indiana-voter-name-concentration',
  'indiana-sponsors-resolved',
  'presiding-officer',
  'indiana-votes-moved',
  'votes-without-bills',
  'federal-delegation',
  'federal-people-resolved',
  'federal-delegation-positions',
  'federal-partial-bills',
  'clerk-sourced-votes',
  'house-vote-tallies',
  'identifier-conflicts',
] as const;
export type QaCheckId = (typeof QA_CHECK_IDS)[number];

export interface QaCheck {
  readonly id: QaCheckId;
  readonly status: QaCheckStatus;
  /** What was measured: '0.12% (61 of 52,410 live positions)'. */
  readonly observed: string;
  /** The rule: '≤ 0.50%'. */
  readonly expectation: string;
}

/** One table. Removable columns are null for tables without removed_at; hidden is null without a removable parent. */
export interface QaTableCount {
  /** SQL name. */
  readonly table: string;
  readonly total: number;
  /** removed_at set. */
  readonly removed: number | null;
  /** Live rows under a removed parent (positions of a removed vote, summaries of a removed version or vote): readers hide them. */
  readonly hiddenUnderRemovedParent: number | null;
  /** total − removed − hidden. */
  readonly live: number;
  /** md5 over the primary keys and live flags, ordered: equal digests prove a no-op re-run (a fingerprint, not security). */
  readonly digest: string;
}

export interface QaSession {
  readonly level: GovernmentLevel;
  readonly identifier: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly startOn: string | null;
  readonly endOn: string | null;
  /** Indiana: the per-session CSV archive URL from raw.downloads (what --from-bulk takes); else null. */
  readonly bulkCsvUrl: string | null;
}

export interface QaRoster {
  /** Indiana seats on today's Indiana-local date, per chamber. */
  readonly indiana: readonly {
    readonly chamber: Chamber;
    readonly seats: number;
    readonly filled: number;
    readonly vacantDistricts: readonly string[];
    readonly overfullDistricts: readonly string[];
  }[];
  /** Tracked federal members: congress_gov legislators with a live, open 'congress:{c}' term. */
  readonly federal: {
    readonly congress: number;
    readonly members: readonly {
      readonly name: string;
      readonly chamber: Chamber;
      readonly bioguide: string | null;
      readonly lis: string | null;
    }[];
  };
}

/** Bills per (level, source, session, bill_type). */
export interface QaBillGroup {
  readonly level: GovernmentLevel;
  readonly source: SourceSystem;
  readonly session: string;
  readonly billType: string;
  readonly bills: number;
  /** detail_fetched_at null. */
  readonly partial: number;
  /** Hydrated bills with no live version (partial bills excluded: they have none by construction). */
  readonly withoutLiveVersions: number;
  /** Bills with a live sponsorship whose legislator is resolved. */
  readonly withTrackedSponsorship: number;
  /** Bills with a live vote. */
  readonly voteLinked: number;
}

/** Live votes per (source, chamber, session, congress session). */
export interface QaVoteGroup {
  readonly source: SourceSystem;
  readonly chamber: Chamber;
  readonly session: string;
  readonly congressSession: number | null;
  readonly votes: number;
  readonly removedVotes: number;
  readonly withoutBill: number;
  /** 'nomination', 'cloture', …, '(none)' for a null motion_kind. */
  readonly withoutBillByMotionKind: Readonly<Record<string, number>>;
  /** Live positions under live votes. */
  readonly positions: number;
  readonly unresolvedPositions: number;
  readonly votesWithoutPositions: number;
  /** Federal: positions ≠ seated Indiana members of the chamber; Indiana: positions ≠ yes + no + present + not voting. */
  readonly positionCountMismatches: number;
  /** House (congress_gov) only: source_updated_at null. */
  readonly clerkSourced: number;
  /** House only: yes + no + present + not voting < QA_THRESHOLDS.houseVoteTallyMin. */
  readonly implausibleTallies: number;
  /** max(source_updated_at). */
  readonly latestSourceUpdate: string | null;
  /** First 25 offending source ids per anomaly, for the reader. */
  readonly examples: Readonly<Record<'withoutPositions' | 'positionCountMismatches' | 'implausibleTallies', readonly string[]>>;
}

/** An unresolved printed name: voters (positions) or sponsors (sponsorships). */
export interface QaUnresolvedName {
  readonly source: SourceSystem;
  readonly session: string;
  readonly chamber: Chamber | null;
  /** As printed by the source ('Mr. Speaker', 'Walker G', 'Young (R-IN)'). Public data. */
  readonly name: string;
  readonly rows: number;
  /** Distinct live votes (voters) or bills (sponsors). */
  readonly parents: number;
}

export interface QaUnresolved {
  /** Live rows under live parents only (M1-10 §4.7): a re-keyed row left behind never counts. */
  readonly voters: readonly QaUnresolvedName[];
  readonly sponsors: readonly QaUnresolvedName[];
  readonly rates: readonly {
    readonly level: GovernmentLevel;
    readonly kind: 'positions' | 'sponsorships';
    readonly unresolved: number;
    readonly total: number;
  }[];
}

/** "Mr./Madam Speaker" positions under live Indiana votes. */
export interface QaPresidingOfficerCredits {
  readonly session: string;
  readonly chamber: Chamber;
  readonly positions: number;
  readonly unresolved: number;
  readonly legislators: readonly { readonly legislatorId: string; readonly name: string; readonly votes: number }[];
}

/** Removed rows split into one-time re-keys and rows that vanished upstream. */
export interface QaRemovals {
  readonly table: string;
  readonly removed: number;
  /** Superseded by a live sibling (same parent and identity): `:undated` → dated cosponsor, name → person-id voter key, hash → roll-call vote key. Null where not computed. */
  readonly superseded: number | null;
  readonly vanished: number | null;
}

export interface QaIdentity {
  /** Person ids several stored Indiana legislators claim (the resolver's own directory, read from the database). */
  readonly indianaPersonIdConflicts: readonly { readonly personId: string; readonly legislators: readonly string[] }[];
  /** Tracked federal members missing a required identifier (bioguide; lis for senators). */
  readonly federalMissingIdentifiers: readonly { readonly name: string; readonly chamber: Chamber; readonly missing: readonly ('bioguide' | 'lis')[] }[];
  /** Federal-scheme identifiers (bioguide, lis, govtrack, opensecrets, fec) held by a state legislator: the conflicts the crosswalk would plan around. */
  readonly federalIdentifiersOnStateLegislators: readonly { readonly name: string; readonly scheme: string; readonly value: string }[];
  /** The latest federal:identifiers run: its failed count is the conflicts it planned around (each named in that run's log). */
  readonly crosswalk: { readonly lastRunAt: string | null; readonly status: RunStatus | null; readonly conflicts: number | null };
}

/** counts as read back (zod, missing keys 0). */
export interface QaRunCounts {
  readonly fetched: number;
  readonly inserted: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly restored: number;
  readonly removed: number;
  readonly skipped: number;
  readonly failed: number;
  readonly failedByKind: Readonly<Record<string, number>>;
  readonly holdsExpired: number;
}

/** One (source, scope). */
export interface QaScopeRuns {
  readonly source: SourceSystem;
  readonly scope: string;
  readonly latest: {
    readonly status: RunStatus;
    readonly startedAt: string;
    readonly finishedAt: string | null;
    readonly since: string | null;
    readonly error: string | null;
    readonly counts: QaRunCounts;
  };
  readonly lastSucceededAt: string | null;
  /** The default --since base: latest succeeded non-null watermark. */
  readonly watermark: string | null;
  /** lastSuccessfulFullPass. */
  readonly lastFullPassAt: string | null;
  /** Latest succeeded non-null source_modified_at (S1). */
  readonly sourceModifiedAt: string | null;
  /** max(source_updated_at) of the scope's rows (§4.5 table); null where the scope has none. */
  readonly latestSourceUpdateSeen: string | null;
  /** Σ counts.votesMoved over all runs of the scope. */
  readonly votesMovedTotal: number;
  readonly staleRunning: number;
}

export interface QaReport {
  readonly schemaVersion: typeof QA_REPORT_SCHEMA_VERSION;
  readonly generatedAt: string;
  readonly checks: readonly QaCheck[];
  readonly tables: readonly QaTableCount[];
  readonly sessions: readonly QaSession[];
  readonly roster: QaRoster;
  readonly bills: readonly QaBillGroup[];
  readonly votes: readonly QaVoteGroup[];
  readonly unresolved: QaUnresolved;
  readonly presidingOfficer: readonly QaPresidingOfficerCredits[];
  readonly removals: readonly QaRemovals[];
  readonly identity: QaIdentity;
  readonly runs: readonly QaScopeRuns[];
}
```

Every array is sorted deterministically (tables by name; groups by their key columns; names by rows descending, then
name; scopes by source, then scope) so two snapshots diff cleanly.

```ts
// qa/parse-ingest-scope.ts
export type IngestScopeRef =
  | { readonly kind: 'federal-members'; readonly congress: number }
  | { readonly kind: 'federal-bills'; readonly congress: number }
  | { readonly kind: 'house-votes'; readonly congress: number; readonly session: CongressSession }
  | { readonly kind: 'senate-votes'; readonly congress: number; readonly session: CongressSession }
  | { readonly kind: 'federal-identifiers' }
  | { readonly kind: 'indiana-sessions' }
  | { readonly kind: 'indiana-people' }
  | { readonly kind: 'indiana-bills'; readonly session: string }
  | { readonly kind: 'unknown'; readonly scope: string };
/** Pure; built from the scope builders' formats, so a format change breaks its tests. */
export function parseIngestScope(scope: string): IngestScopeRef;

// qa/collect-qa-report.ts
export interface QaDependencies {
  readonly db: Database;
  readonly clock: Pick<Clock, 'now'>;
}
/**
 * Every section inside one `repeatable read, read only` transaction: one consistent snapshot, and a write is
 * impossible. Reads removed rows on purpose (M1-10 §4.6 rule 3; each such query says so in a comment).
 */
export function collectQaReport(deps: QaDependencies): Promise<QaReport>;

// qa/evaluate-qa-checks.ts
/** Pure: the 19 checks of §1.6, in QA_CHECK_IDS order. */
export function evaluateQaChecks(report: Omit<QaReport, 'checks'>, thresholds?: QaThresholds): readonly QaCheck[];

// qa/render-qa-report.ts
/** Pure. Sections in report order; lists cut at 25 lines with '… and N more' (the JSON keeps everything); numbers via Intl.NumberFormat('en-US'). */
export function renderQaReport(report: QaReport): string;

// commands/qa.ts
export const QA_EXIT_CODES = { ok: 0, failure: 1, invalidUsage: 2, checksFailed: 3 } as const;
export type QaExitCode = (typeof QA_EXIT_CODES)[keyof typeof QA_EXIT_CODES];
export interface QaCommandOverrides {
  readonly loadEnv?: (() => Env) | undefined;
  readonly clock?: Clock | undefined;
  readonly writeStdout?: ((text: string) => void) | undefined;
}
/** --json → JSON.stringify(report, null, 2); else the text. 0 when no check fails, 3 when one does. */
export function runQaCommand(rawOptions: unknown, overrides?: QaCommandOverrides): Promise<QaExitCode>;
export function registerQaCommand(program: Command, overrides?: QaCommandOverrides): void;
```

```ts
// qa/qa-thresholds.ts
export const QA_THRESHOLDS = {
  indianaUnresolvedPositionRateMax: 0.005,
  indianaUnresolvedNameVotesMax: 10,
  indianaUnresolvedSponsorshipRateMax: 0.005,
  indianaSeats: { house: 100, senate: 50 },
  federalSeats: { house: 9, senate: 2 },
  presidingOfficerLegislatorsMax: 1,
  clerkSourcedVotesPerSessionMax: 25,
  houseVoteTallyMin: 400,
  staleRunningRunAgeMs: 6 * 3_600_000,
} as const;
export type QaThresholds = typeof QA_THRESHOLDS;
```

### 3.7 `packages/ingest/src/index.ts`

What later milestones need and nothing speculative (M1-07's rule for geo): M5 schedules the three commands
in-process and reads QA; M1-12's alerting hook reads `SourceDataError`; M4 uses the motion-kind vocabulary.

```ts
export { type FederalCommandOverrides, runFederalCommand } from './commands/federal.js';
export { runIndianaCommand } from './commands/indiana.js';
export { QA_EXIT_CODES, type QaCommandOverrides, type QaExitCode, runQaCommand } from './commands/qa.js';
export { EXIT_CODES as FEDERAL_EXIT_CODES, type ExitCode as FederalExitCode } from './federal/run-federal-ingest.js';
export { EXIT_CODES as INDIANA_EXIT_CODES, type IndianaExitCode } from './indiana/constants.js';
export { collectQaReport, type QaDependencies } from './qa/collect-qa-report.js';
export { evaluateQaChecks } from './qa/evaluate-qa-checks.js';
export { renderQaReport } from './qa/render-qa-report.js';
export {
  QA_CHECK_IDS, QA_REPORT_SCHEMA_VERSION, type QaCheck, type QaCheckId, type QaCheckStatus, type QaReport,
} from './qa/qa-report.js';
export {
  INGEST_ERROR_CODES, type IngestErrorCode, IngestAlreadyRunningError, NoTrackedMembersError, SourceDataError,
  SourceUnavailableError,
} from './common/errors.js';
export { MOTION_KINDS, type MotionKind } from './common/motion-kind.js';
```

Nothing is re-exported from `cli.ts`: its direct-run guard (`process.argv[1]` ends with `cli.ts`) would fire inside
any importer whose own entry file is a `cli.ts`, such as a future scheduler. The placeholder `INGEST_PACKAGE_NAME` is
removed (nothing references it).

## 4. Data flow

### 4.1 `ingest federal` with the Senate wired

1. `parseFederalOptions` validates every flag, the two new ones included, before any I/O (exit 2 on a problem).
2. Env, one `HttpClient`, one database; `createFederalDependencies` as today.
3. `runFederalIngest` takes `FEDERAL_INGEST_ADVISORY_LOCK_KEY` (not in a dry run), abandons stale
   `congress_gov` / `federal:` rows, and runs members → votes → bills.
4. The votes step runs `runHouseVotesStep` (session 1, then 2), then the injected `senateVotesStep(context)`:
   1. `createSenateVotesDependencies({ db: context.database, http: context.http, logger, clock }, { dryRun })`.
   2. `runSenateVotesForCongress`: the crosswalk once (it abandons its own stale `federal:identifiers` row, which is
      safe under the lock), then `runSenateVotesSession` for each of `sessionsToIngest(congress, now)` reversed:
      119-2, then 119-1.
   3. `[crosswalk, ...sessions].map(toFederalStepReport)`. A throw (only a `RangeError` or a lost database can)
      becomes the existing failed `senate:votes` report.
5. `exitCodeFor` folds every report: a failed report → 1; else any `failed` > 0 → 3; else 0.

The closed session 119-1 costs one conditional menu request on a routine run (a 304), plus the since window over
its known votes, which is empty once the session is over. It is never fully re-passed unless forced: only the latest
session gets the weekly pass.

### 4.2 One Senate session (changes in bold)

1. `abandonStaleRuns(senate_gov, scope)`; session id; `previous` = last watermark; last full pass;
   **`previousMenuLastModified = lastSuccessfulSourceModifiedAt(senate_gov, scope)`**.
2. Full pass or incremental, as today; `since`; `runs.start`.
3. Known votes; the menu (conditional unless full pass); the not-found handling is unchanged.
4. `plan = planVoteFetches(menu, known, mode)`.
   **`refusal = findMenuLoss({ …, menuLastModified: menuLastModified(meta), previousMenuLastModified,
   maxVanishedVotes: options.maxVanishedVotesPerFullPass ?? MAX_VANISHED_VOTES_PER_FULL_PASS, allowStaleMenu:
   options.allowStaleMenu ?? false })`.**
   **On a refusal:** log warn `Senate menu refused; continuing without marking` with the reason, the context and the
   flag that overrides it (`--allow-stale-menu` for `stale-menu`, `--max-vanished <n>` for `too-many-vanished`,
   none for `empty-menu`); `fallbackSince = since ?? resolveSince({ explicitSince: options.since,
   lastSuccessfulWatermark: previous }) ?? now − 1 day`; `plan = planVoteFetches(menu, known, { kind: 'incremental',
   sinceDate: easternCalendarDate(fallbackSince) })`. The incremental plan has `keepVoteNumbers` null, so nothing can
   be marked.
5. Fetch and load each planned vote with `common/process-item.ts`, as today.
6. Mark vanished votes only when `plan.keepVoteNumbers` is not null (an accepted full pass); then relink.
7. Counts: today's tally, plus **`failed + 1` and `failedByKind['menu-lost-votes'] = 1` on a refusal**, and the
   item failures' kinds. **Holds** (`watermarkHolds(items)`, now keyed) **→ `partitionWatermarkHolds(holds, now)`;**
   the expired ones are logged and counted; `watermark = foldWatermark({ previous, seen, holds: active })`, where
   **`seen` is empty unless the menu is trusted**. A *trusted* menu was fetched (200) and was not refused as
   `empty-menu` or `stale-menu`; a menu refused only for `too-many-vanished` is trusted for its timestamps (it is newer
   than the last trusted one and not empty) but still marks nothing.
8. `runs.finish({ status: 'succeeded', counts, watermark, error: null, since: refusal ? fallbackSince : undefined,
   sourceModifiedAt: trusted ? menuLastModified : null })`. A 304, an empty menu or a stale menu stores null, so the
   lookup keeps the last trusted value and the next comparison is never weakened.

Failures outside one vote (the menu unreadable, `menu-unavailable`, `NoTrackedMembersError`, the breaker, the
database) still fail the run with no watermark, as today.

### 4.3 The hold cap in each step

| Step | Holds today | Change |
|---|---|---|
| Federal `runStep` (members, bills, House votes) | failed results' `holdWatermarkAt` | partition at `deps.clock.now()` with the results' keys; fold the active holds; log and count the expired ones |
| Senate session | `watermarkHolds(items)` (Eastern midnight of a failed or unpublished vote) | as §4.2 step 7 |
| Indiana bills step | the single oldest failed `updated_at` | the tally keeps every failed bill's `{ key: openstatesBillId, at: updatedAt }`; `watermarkFor` folds with `common/foldWatermark` over the active holds; `foldBillsWatermark` is deleted |

### 4.4 Indiana changes

- **Vote moves (P6).** Inside `loadBillBundle`'s transaction, after the existing live-conflict check and before
  `markRowsRemoved`: one query for incoming keys that exist **removed** under a different bill (it reads removed rows
  on purpose and says so). They become `movedVotes`; `upsertBySourceKey` then restores each under this bill, as it
  already does. `processBillRecord` logs warn `Vote moved between bills` per move (`voteKey`,
  `fromBillSourceId`, `toBillSourceId`) and adds `votesMoved`.
- **Failure kinds.** `recordFailure` collects `failure.kind`; the finish writes
  `failedByKind = countFailureKinds(kinds)` (so a `load-conflict` is visible on its own).
- **Sessions step.** It finishes with `sourceModifiedAt` = the parsed `jurisdiction.latest_bill_update` (an
  unparseable value is null plus a warn).
- **Run rows.** `ingest-context.ts` creates one `createIngestRunStore(db, clock)` and its wrappers call
  `start` / `recordProgress` / `finish`; `people-step.ts` calls `lastSuccessfulRunStart('openstates', scope)`;
  `bills-step.ts` and `bulk-archive-source.ts` call `lastSuccessfulWatermark('openstates', scope)`. The request meter
  calls `common/ingest-run-requests.ts`.

### 4.5 `just qa`

1. Commander parses `--json`; anything else is a usage error (exit 2).
2. `loadEnv` (exit 2 on an invalid environment, as `ingest federal`); `createDatabase`; a stderr logger.
3. `collectQaReport` opens one `repeatable read, read only` transaction and runs the sections:

| Section | Reads |
|---|---|
| tables | every table of the schema (derived like `listRemovableTables`): `count(*)`; `removed_at is not null` for removable tables; live rows under a removed parent for tables with a foreign key to a removable table, derived from `getTableConfig(table).foreignKeys` (today: `vote_positions → votes`, `summaries → bill_versions` and `→ votes`; a unit test pins the set); `md5(string_agg(pk ‖ ':' ‖ live, ',' order by pk))` over the primary-key columns |
| sessions | `legislative_sessions`; `raw.downloads[]` parsed with a lenient zod schema (`.catch`) for the CSV archive URL |
| roster | Indiana: state districts of `INDIANA_DISTRICT_CYCLE` left-joined to live Open States terms covering today's Indiana-local date (`toIndianaLocalDate`); federal: Congress.gov legislators with a live, open `congress:{congressForDate(now)}` term, with their `bioguide` and `lis` identifiers |
| bills | per (level, source, session, bill_type): count, partial, hydrated without a live version, with a live resolved sponsorship, with a live vote |
| votes | per (source, chamber, session, congress session), live votes only: without a bill (by `motion_kind`), live positions, unresolved, votes without positions, count mismatches (federal: positions vs Indiana members of that chamber with a live term covering `voted_on`; Indiana: positions vs yes + no + present + not voting), Clerk-sourced and implausible tallies (House), `max(source_updated_at)`, first 25 examples |
| unresolved | live positions under live votes, and live sponsorships, with `legislator_id` null, grouped by (source, session, chamber, printed name); rates per level |
| presiding officer | live positions under live Indiana votes whose `voter_name ilike '%speaker%'`, filtered with M1-06's `isPresidingOfficerName(name, chamber)`, grouped by (session, chamber) with the credited legislators' names |
| removals | removed rows per removable table; `superseded` for sponsorships (a live row on the same bill with the same role and sponsor name), positions (a live row on the same vote with the same voter name) and votes (a live vote on the same bill, chamber, date and question); null elsewhere |
| identity | `readVoterDirectoryEntries(tx)` + M1-06's directory builder → `personIdConflicts` with names; tracked federal members missing `bioguide` / `lis`; identifiers of schemes `bioguide`, `lis`, `govtrack`, `opensecrets`, `fec` held by a state legislator; the latest `federal:identifiers` run's status and `failed` |
| runs | per (source, scope) of `ingest_runs`: the latest row, the latest succeeded row, the watermark, the last full pass and the source-modified instant (the store's semantics), `counts` read back with zod (missing keys 0), Σ `votesMoved`, `running` rows older than 6 h, and the latest source update seen (below) |

   Latest source update seen, by `parseIngestScope(scope).kind`:

| Kind | Value |
|---|---|
| `federal-members` / `indiana-people` | `max(legislators.source_updated_at)` for `congress_gov` / `openstates` |
| `federal-bills` / `indiana-bills` | `max(bills.source_updated_at)` for the source and that session |
| `house-votes` / `senate-votes` | `max(votes.source_updated_at)` of the live votes of that source, session and congress session (Senate: `modify_date`) |
| `indiana-sessions` | `source_modified_at` (upstream `latest_bill_update`): compare it with `indiana-bills` to see whether we lag upstream |
| `federal-identifiers`, `unknown` | null |

4. `evaluateQaChecks(report)` (pure) → `checks`.
5. stdout gets the JSON or the text (`process.stdout.write`; the logger writes to stderr). Exit 3 when any check is
   `fail`, else 0; a database error propagates to the CLI entry: `ingest qa failed: …`, exit 1.

Text layout, in this order: header (time, schema version) · CHECKS · TABLES (with the note "`removed` includes
one-time re-keys: see REMOVALS") · INGEST RUNS (scope, source, last run, status, watermark, last full pass, source
modified, latest update seen, counts with `failed (kind n, …)`, holds expired, votes moved) · SESSIONS · ROSTER ·
BILLS · VOTES · UNRESOLVED VOTERS · UNRESOLVED SPONSORS · PRESIDING OFFICER · REMOVALS · IDENTITY.

Privacy: the schema holds no address, ZIP, coordinate or IP, so QA cannot print one. It prints legislator names and
public identifiers; subscriber tables appear as counts and digests only.

### 4.6 Backfill runbook

#### 4.6.1 Preconditions

- The card branch is complete and `just check` is green; record `git rev-parse HEAD`.
- `just up && just db-migrate && just db-seed` (dev database `justus`).
- `.env` has a registered `CONGRESS_API_KEY` (the first federal step logs a warning if `x-ratelimit-limit` < 1,000)
  and `OPENSTATES_API_KEY`.
- No other Open States run today, or note the "earlier today" figure that `ingest indiana` prints.
- `mkdir -p /tmp/m1-08 && just qa --json > /tmp/m1-08/qa-0-empty.json`.

#### 4.6.2 Indiana 2026: bulk first

| Step | Command | Open States requests | Duration | Purpose |
|---|---|---|---|---|
| I-1 | `just ingest indiana --session 2026 --bill "HB 1001"` | ≈ 6 (sessions 1, people ≈ 4, one bill batch 1) | < 1 min | the 2026 roster and terms (the hard-date data) and the sessions with their archive URLs |
| I-2 | `just qa` | 0 | seconds | SESSIONS shows the 2026 CSV archive URL |
| I-3 | `just ingest indiana --session 2026 --from-bulk "<csv url>"` | ≈ 5 (sessions, people, 0–2 former members by id) | minutes (database-bound: ≈ 850 bills, 689 votes, ≈ 52,000 positions) | the whole session from the archive; watermark = the archive's Generated At |
| I-4 | `just ingest indiana --session 2026` | ≈ 2–6 | < 1 min | API catch-up: `updated_since` ∪ `action_since` from the archive − 1 day |
| I-5 | `just ingest indiana --session 2026 --full` | ≈ 45–50 | ≈ 5 min at 10/min | the weekly safety net at full scale, and a bulk-vs-API cross-check (`updated` > 0 means the API differs from the archive: explain it) |
| I-6 | `just qa` | 0 | seconds | Indiana checks |

Budget: ≈ 65 of 250 for the backfill and ≈ 60 for its re-run (§4.6.4), ≈ 125 in one UTC day. An exit 75 (quota stop)
means: run the same command again after 00:00 UTC (20:00 EDT). The bulk path is the primary one because it costs ≈ 5
requests for the whole session, where the API path costs ≈ 50 and grows with longer sessions (2027 is a budget
session).

#### 4.6.3 Federal: 119th Congress

| Step | Command | Requests | Duration | Purpose |
|---|---|---|---|---|
| F-1 | `just ingest federal --congress 119 --only members` | 12 Congress.gov | < 1 min | 11 members, terms, bioguide identifiers |
| F-2 | `just ingest federal --congress 119 --only votes` | ≈ 700 Congress.gov (House list pages + `/members`), then 2 crosswalk + ≈ 920 senate.gov (119-2 ≈ 260, 119-1 659) | ≈ 9 min House at 1.39/s + ≈ 8 min Senate at 2/s | House roll calls; the crosswalk (after F-1, as M1-05 requires); both Senate sessions newest first, each a full pass on its first run |
| F-3 | `just ingest federal --congress 119 --only bills` | ≈ 100 lists + ≈ 2,500 `/cosponsors` | ≈ 31 min | partial rows for every sponsored and cosponsored bill, with cosponsor dates (Dakota, M1-04 gate 1) |
| F-4 | `just ingest federal --congress 119 --only bills --hydrate all` | ≈ 3,000 bills × 2–5 ≈ 12,000 | ≈ 2.4 h | detail, actions, versions, CRS summaries; resumable: a re-run hydrates what is left (or run `--hydrate 1000` until QA shows no partial bills) |
| F-5 | `just qa` | 0 | seconds | federal checks |

About 15,300 Congress.gov requests in ≈ 3.1 h of pacing; the client's 5,000/h bucket keeps every run inside the
quota. Votes run before bills, as `FEDERAL_STEP_ORDER` does, so vote-linked partial bills are in the hydration queue
(where they rank first) when F-4 runs; this is why the order differs from members → crosswalk → bills → votes.

#### 4.6.4 Re-run no-op proof (AC4)

1. `just qa --json > /tmp/m1-08/qa-1-backfilled.json`.
2. Re-run I-1, I-3, I-4, I-5, F-1, F-2, F-3, F-4 in that order. Expected: exit 0 (one exception below); every new `ingest_runs`
   row has `inserted`, `updated`, `removed`, `restored` = 0 (or absent) and no `failedByKind`; requests ≈ 60 Open
   States and ≈ 150–300 Congress.gov (member lists, house-vote list pages, short-circuited refreshes of bills updated
   in the last day) plus ≈ 2–30 senate.gov (two conditional menus and the since window). One expected exception: if
   I-4 or I-5 moved the bills watermark past the archive's Generated At, the I-3 re-run is refused before any request
   or write (`OPENSTATES_BULK_ARCHIVE_STALE`, exit 1). That refusal is the no-op by construction; record it.
3. `just qa --json > /tmp/m1-08/qa-2-rerun.json`, then compare:
   `jq -S '[.tables[] | select(.table != "ingest_runs") | {table, total, removed, hiddenUnderRemovedParent, digest}]'`
   on both files must print identical output (`diff` empty); the checks must be unchanged.
4. The results document records the per-command table (exit, requests, counts) and the digest comparison.

#### 4.6.5 Production first sync: the hard date

The target database is open question 1. The commands do not depend on this card except `just qa`; before M1-08
merges, the archive URL comes from SQL instead:

```sh
# P-1 (recommended option): a separate database in the existing container
docker exec just_us_postgres createdb -U justus justus_production
PROD=postgres://justus:justus@localhost:5433/justus_production
DATABASE_URL=$PROD just db-migrate && DATABASE_URL=$PROD just db-seed
# P-2 roster first, then the archive URL
DATABASE_URL=$PROD just ingest indiana --session 2026 --bill "HB 1001"
docker exec just_us_postgres psql -U justus -d justus_production -At -c \
  "select d->>'url' from legislative_sessions s, jsonb_array_elements(s.raw->'downloads') d
   where s.level = 'state' and s.identifier = '2026' and d->>'data_type' = 'csv'"
# P-3 the session, then the API catch-up
DATABASE_URL=$PROD just ingest indiana --session 2026 --from-bulk "<csv url>"
DATABASE_URL=$PROD just ingest indiana --session 2026
# P-4 verify the Speaker positions resolved (or `just qa` once M1-08 is merged: presiding-officer must pass)
docker exec just_us_postgres psql -U justus -d justus_production -At -c \
  "select count(*) from vote_positions p join votes v on v.id = p.vote_id and v.removed_at is null
   where v.source = 'openstates' and p.removed_at is null and p.legislator_id is null
     and lower(p.voter_name) like '%speaker%'"
# P-5 a dump outside the Docker volume (`just nuke` deletes the volume)
mkdir -p ~/just_us-backups && docker exec just_us_postgres pg_dump -U justus -Fc justus_production \
  > ~/just_us-backups/justus_production-$(date -u +%F).dump
```

- **Dates.** Target ≤ Oct 16, 2026; hard stop Nov 3, 2026. It needs only M1-06 (merged), so it can run as soon as
  open question 1 is answered, before this card's implementation. After M1-08 merges, re-run P-3 and `just qa`
  against it (a no-op) and take a new dump.
- **Second date.** The 119th federal sync in production must run before Jan 3, 2027: after that the members step
  can no longer list the 119th delegation (Congress.gov has no "current members" for a past Congress), so it uses
  F-1…F-4 against the same target once M1-08 is merged.
- **Safety.** Prefix every production command with `DATABASE_URL=…`; never `export` it. `just db-reset` drops
  whatever `DATABASE_URL` names (M1-09's remote guard does not cover a local database).

#### 4.6.6 Results document and the schema revisit (AC5, AC6)

`docs/research/backfill-2026-09.md` (the AC's path; the run dates go in its header), committed on the card branch:

1. Run metadata: UTC dates, commit, database, key tiers, operator.
2. Commands: the §4.6.2–4.6.3 tables filled in with exit codes, durations, requests (Open States from the run
   report's budget line, Congress.gov from `rateLimitRemaining` in the step logs, senate.gov from the request logs).
3. QA after the backfill: the CHECKS block and the full text report.
4. Comparison with the sources, with tolerances:

| Quantity | Ours | Source | Tolerance |
|---|---|---|---|
| Indiana current legislators | ROSTER | 150 seats | exact, vacancies named |
| Indiana bills by type | BILLS (session 2026) | the archive's bill count; 742 HB + SB (planning research) | archive: exact; 742: ± 1 %, else explained |
| Indiana roll calls | VOTES (openstates) | 689 in the bulk export | exact, or differences explained by I-5 |
| Indiana positions | VOTES positions | Σ counted totals | equal except the listed count mismatches |
| Federal members | ROSTER federal | 11 | exact |
| Senate roll calls 119-1 / 119-2 | VOTES (senate_gov) | menu entries minus secret-session and unpublished entries | exact |
| House roll calls 119-1 / 119-2 | VOTES (congress_gov) | house-vote `pagination.count` per session | exact |
| Sponsored / cosponsored bills | BILLS (`withTrackedSponsorship`) | two members' 119th-Congress counts on congress.gov | exact for both |

5. Every `warn` explained.
6. The no-op proof (§4.6.4).
7. Fixes made (commit hashes) and follow-ups for the orchestrator to card.
8. **Schema revisit** (M1-02, Dakota "revisit table set at M1-08 QA"): measurements, a recommendation each, and a
   line for Dakota's decision at Gate 2:

```sql
-- children per hydrated bill (partial federal bills have none by construction), live rows only, per level
select b.level, count(*) as bills,
       round(avg(a.n), 1) as avg_actions, max(a.n) as max_actions,
       round(avg(v.n), 1) as avg_versions, max(v.n) as max_versions, sum(v.n) as versions
from bills b
cross join lateral (select count(*) as n from bill_actions x where x.bill_id = b.id and x.removed_at is null) a
cross join lateral (select count(*) as n from bill_versions x where x.bill_id = b.id and x.removed_at is null) v
where b.detail_fetched_at is not null
group by b.level;
-- table sizes and ingest_runs growth
select relname, pg_size_pretty(pg_total_relation_size(relid)) from pg_statio_user_tables order by pg_total_relation_size(relid) desc;
select source, scope, count(*) as runs, max(pg_column_size(counts)) as max_counts_bytes from ingest_runs group by 1, 2;
```

   - `bill_actions`: keep if bills carry actions and M4's significance rules need classifications (expected); note
     the size of `raw`.
   - `ingest_runs`: keep, with S1/S2 it carries what QA needs; record rows per day for an M5 retention decision.
   - summaries per version: Σ live versions of tracked bills is M3's number of summaries; if the average exceeds 3
     per bill, recommend summarising the latest version plus a "what changed" note in M3.

9. Production first sync: date, target, Speaker check, dump file name.

#### 4.6.7 Why plain commands, not a `just backfill` recipe

The backfill has decision points a recipe cannot express without swallowing errors: the archive URL exists only
after the first Indiana run; exit 75 means "wait for the UTC reset", not "abort"; the I-3 re-run is expected to be
refused once the watermark has passed the archive; federal exit 3 calls for reading the failures, not stopping. A
recipe stops at the first non-zero exit, and `-` prefixes would hide real failures. The commands are few, are already
`just ingest …` with positional arguments, and the steady-state sequence belongs to M5's scheduler. The runbook and
the results document are the reproducible artifact; the production sync follows them.

#### 4.6.8 Fix what it surfaces

A defect QA surfaces is fixed on the card branch when it is small and inside the design (a mapping rule, a missed
alias, a query); the run is repeated and the fix noted in the results document. Anything larger becomes a follow-up
for the orchestrator to card. The tester and reviewer see both.

## 5. Error taxonomy

**Typed results (expected outcomes, never thrown):**

| Outcome | Type | Handling |
|---|---|---|
| A Senate menu that may not drive a full pass | `MenuLossRefusal \| null` from `findMenuLoss` (was a thrown `SourceDataError` `menu-lost-votes`) | P5 fallback; one failed item of kind `menu-lost-votes`; exit 3 |
| A hold older than the cap | `PartitionedWatermarkHolds.expired` | warn log with keys; `holdsExpired` |
| An Indiana vote restored under another bill | `MovedVote[]` | warn log; `votesMoved` |
| A data-quality finding | `QaCheck.status` `warn` / `fail` | report content; exit 3 only for `fail` |
| An invalid flag (`--max-vanished x`, `--allow-stale-menu --only bills`, an unknown `qa` option) | `Result<…, InvalidIngestArgumentError>` | exit 2 with every problem listed |

**Thrown:**

| Error | Where | Effect |
|---|---|---|
| `RangeError` (a programmer error) | invalid options to `runSenateVotesForCongress`, `findMenuLoss`, `partitionWatermarkHolds` | the seam turns a throw into the failed `senate:votes` report (exit 1) |
| `SourceDataError` (now with `invariant`) | every existing throw site, including `menu-unavailable` (no menu while votes are stored: there is nothing to fall back on) | item or session failure, as today |
| `EnvValidationError` | `just qa` | exit 2 (as `ingest federal`) |
| database errors | `collectQaReport` | propagate: `ingest qa failed: …`, exit 1 |

No new error class or code. New failure-kind strings in `counts` (S2): `menu-lost-votes`, `identifier-conflict`;
the others are existing `BillFailureKind`s, invariants and codes.

**Exit codes:** `ingest federal` 0 / 1 (failed step or lock held) / 2 (usage or configuration) / 3 (items failed),
unchanged; `ingest indiana` 0 / 1 / 75, unchanged; `qa` 0 (no failing check) / 1 (unexpected error) / 2 (usage or
configuration) / 3 (a check failed).

**New log lines** (structured, on stderr, no personal data):

| Message | Level | Fields |
|---|---|---|
| `watermark hold expired` | warn | `scope`, `holds: [{ key, at }]` |
| `Senate menu refused; continuing without marking` | warn | `scope`, `reason`, the refusal context, `override` |
| `Vote moved between bills` | warn | `voteKey`, `fromBillSourceId`, `toBillSourceId` |
| `Clerk probe stopped: a roll call could not be loaded` | warn | `sourceId`, `probed`, `kind` |
| `ingest item failed` (one message for both runners) | error | `key`, `errorClass`, `err` |

## 6. Idempotency, rate limits, and retries

- **No-op re-runs** (AC4, M1-10 §4.7): both the live and the removed counts are unchanged, every table digest except
  `ingest_runs` is unchanged, and each re-run's counts show `inserted`, `updated`, `removed` and `restored` at 0.
  `failedByKind`, `holdsExpired` and `votesMoved` are absent when zero, so a clean re-run writes the same counts
  shape as today.
- **QA** runs in one `repeatable read, read only` transaction: it cannot write and sees one snapshot. It takes no
  advisory lock.
- **Senate fallback**: an incremental run, idempotent like any other. While a refusal persists, each run costs one
  unconditional menu request and keeps loading new votes; nothing is marked until a full pass is accepted.
- **Vote moves** happen once; afterwards the vote is live under its new bill and a re-run sees no move.
- **Hold expiry** is a pure function of the stored holds and the run's clock.
- **Locks**: the Senate step runs inside `runFederalIngest`'s advisory lock (none in a dry run); the crosswalk's and
  each session's own `abandonStaleRuns` are safe under it. Indiana's per-bill lock is unchanged (M1-09 owns the
  run-level question).
- **Rate limits** are the M1-03 host policies, unchanged: Congress.gov 5,000/h, senate.gov and GitHub Pages
  (2/s), Open States 10/min and 250/day (metered through `ingest_runs`). Per routine federal votes run the wiring adds
  the crosswalk (2 requests) and the closed session's conditional menu (1). P2 removes 1 + N requests per withdrawn
  listing per run; P3 caps a broken probe at one failed request instead of up to 1,000.
- **Retries**: M1-03's per-request retries are unchanged; P1 bounds how long a failing item keeps its window open;
  P3 and P4 as described.

## 7. Configuration

| Name | Kind | Default | Notes |
|---|---|---|---|
| `DATABASE_URL` | env | `.env` | the only variable `just qa` needs; prefix it to target another database (the shell wins over `.env`, verified) |
| `CONGRESS_API_KEY` | env | none | `ingest federal` |
| `OPENSTATES_API_KEY` | env | none | `ingest indiana` |
| `LOG_LEVEL` | env | `info` | logs go to stderr |
| `--max-vanished <n>` | `ingest federal` | 5 (`MAX_VANISHED_VOTES_PER_FULL_PASS`) | non-negative integer; needs the votes step |
| `--allow-stale-menu` | `ingest federal` | off | needs the votes step |
| `--json` | `qa` | off (text) | one JSON document on stdout |

Constants in code: `MAX_WATERMARK_HOLD_AGE_MS` (7 days), `QA_THRESHOLDS` (§1.6), `MAX_RUN_ERROR_LENGTH` (2,000), P4's
trigger (25 per session). **No justfile change is requested**: `ingest`, `qa`, `board`, `card` and `test` already pass
arguments as positionals (P7), and §4.6.7 argues against a backfill recipe.

## 8. Test plan

The card's acceptance criteria in order: **AC1** Indiana 2026 (150 legislators, ~742 bills plus resolutions, every
floor roll call with positions, unresolved names below the agreed threshold) · **AC2** 119th Congress (11 members,
all sponsored/cosponsored bills, House and Senate roll calls for both sessions with Indiana positions, votes without
bills counted) · **AC3** `just qa` contents · **AC4** re-runs are no-ops within quotas · **AC5** results committed ·
**AC6** M1-02 schema decisions revisited · **AC7** recipe re-check, Senate wiring, consolidation, exports · **AC8**
Senate step (crosswalk once, newest first, counts mapping, identifier conflicts, a permanently failing vote) · **AC9**
federal watermark policy (hold cap, withdrawn items) · **AC10** positions only under live votes, ingest-run-log
consolidated · **AC11** menu-loss guard overrides or fallback, the menu's own Last-Modified · **AC12** re-key
reading, Clerk-sourced votes and backoff, `DRY_RUN_SESSION_ID`, Clerk probe, the 3-run cosponsor test · **AC13** hard
date, Speaker flag, failure kinds, vote moves.

### 8.1 Acceptance criteria → tests

| AC | Unit (`*.test.ts`) | Integration (`*.integration.test.ts`) | Runbook / review |
|---|---|---|---|
| AC1 | `qa/evaluate-qa-checks.test.ts`: `indiana-roster` (100/50 pass, a vacancy warns, a district with two holders fails); `indiana-votes-have-positions`; `indiana-voters-resolved` 0.50 % pass / 0.51 % fail; name concentration 10 pass / 11 fail; `indiana-sponsors-resolved` | `qa/collect-qa-report.integration.test.ts`: roster from seeded districts and terms on a fixed date; unresolved names grouped (live under live only); a vote without positions listed | I-6; §4.6.6 comparison table |
| AC2 | checks `federal-delegation`, `federal-people-resolved`, `federal-delegation-positions`, `votes-without-bills` | `federal/senate/senate-votes-federal-step.integration.test.ts`: both sessions load Indiana positions; collect test: votes without bills by motion kind (recorded nomination vote 119-2-00241 → `nomination`), a delegation mismatch from seeded terms | F-5; comparison table |
| AC3 | `qa/render-qa-report.test.ts` (every section in order, truncation with "… and N more", the re-key note, number formatting); `qa/parse-ingest-scope.test.ts` (every scope builder's output and an unknown scope) | collect test: tables (live / removed / hidden), bills without live versions, partial bills, per-scope watermark / last full pass / source modified / latest update seen; `commands/qa.integration.test.ts`: text, `--json` (`schemaVersion` 1, parseable), exit 0 clean, exit 3 on a failing check, exit 2 on an invalid environment | I-2, I-6, F-5 |
| AC4 | — | `qa/no-op-rerun.integration.test.ts`: federal (members and votes from replayed Congress.gov and senate.gov fixtures) and Indiana (fake client and the bulk zip fixture) each run twice → identical table digests; second-run counts have no insert, update, removal or restoration; the existing Indiana budget tests stand | §4.6.4 |
| AC5 | — | — | the document has the §4.6.6 sections (reviewer) |
| AC6 | — | — | §4.6.6 item 8; Dakota decides at Gate 2 |
| AC7 | `index.test.ts`: each §3.7 export resolves; importing the index with `process.argv[1]` ending in `cli.ts` runs nothing; survivors' merged tests (§1.4); `federal/federal-options.test.ts` | `tools/justfile-arguments.integration.test.ts` (§8.2); the adapter test | `rg -n "TODO\(M1-08\)" packages` is empty; both `support/` directories are gone |
| AC8 | `federal/senate/senate-votes-federal-step.test.ts`: `toFederalStepReport` pads, drops `relinked`, keeps status, error and kinds | adapter test: one `federal:identifiers` row, then `senate:votes:119-2`, then `senate:votes:119-1` (by `started_at`); a failing crosswalk still runs both sessions; dry run writes no row (row counts unchanged); a second concurrent run gets `IngestAlreadyRunningError`; collect test: the identity section (a person-id conflict, a senator without `lis`, a bioguide id on a state legislator); `federal/senate/senate-votes-step.failures.integration.test.ts`: a vote failing on every run holds the watermark for 7 days, then the hold expires (`holdsExpired` 1, watermark advances) and the next weekly full pass re-fetches it | — |
| AC9 | `common/watermark.test.ts`: exactly 7 days is active, 7 days + 1 ms expires, all expired → the fold equals the base, RangeError cases; `federal/steps/step-runner.test.ts`: `runStep` with a fake store counts and logs expired holds | `federal/steps/bills-step.policies.integration.test.ts`: a refresh failing for 8 days stops holding; a hydrated bill with a live withdrawn Indiana cosponsorship that the member's list still shows → the next run requests no `/bill/…` for it (request spy) and records it unchanged | — |
| AC10 | — | collect test: a removed Indiana vote's live positions count as hidden, not live, and its unresolved positions are not listed; `common/ingest-run-store.integration.test.ts`: Indiana's progress and meter semantics, `sumApiRequestsSince`, `lastSuccessfulRunStart`, prefix vs full-scope abandonment (another source untouched), succeeded rows without a watermark skipped, `finish` with `since` and `sourceModifiedAt`, the dry-run store writes nothing | — |
| AC11 | `federal/senate/menu-loss-guard.test.ts`: stale only against the previous trusted Last-Modified (an older or newer watermark is irrelevant), no stored value → no stale check, the `Date` header ignored, `allowStaleMenu` skips it, `maxVanishedVotes` raises the limit, reasons and order unchanged; `federal-options.test.ts`: both flags and their votes-step requirement | `federal/senate/senate-votes-step.menu-guard.integration.test.ts` (extended): a refusal falls back (the new vote loads, nothing is marked, the row is `succeeded` with a non-null `since`, `failedByKind['menu-lost-votes']` is 1, the last full pass is unchanged, the next run retries the full pass); `maxVanishedVotesPerFullPass: 6` marks six; `allowStaleMenu` completes the pass and stores its Last-Modified; `source_modified_at` set for a trusted 200, null for a 304 or a menu refused as empty or stale; packages/db conformance test has the column | — |
| AC12 | `render-qa-report.test.ts` (the re-key note) | collect test: REMOVALS splits superseded from vanished (`:undated` → dated sponsorship, name → person-id position, hash → roll-call vote) and counts Clerk-sourced votes; `federal/steps/house-votes-step.probe.integration.test.ts`: a recorded senate.gov roll-call XML served at a Clerk URL throws `HttpSchemaMismatchError` → one failed roll, no request for the next roll, warn logged; a transport failure also stops at the first; a 404 still ends the probe normally; `bills-step.policies.integration.test.ts` 3-run test: run 1 (`/cosponsors` without the member) writes `cosponsor:{b}:undated`; run 2 (with the member) marks it removed and inserts the dated row (`removed` 1); run 3 requests no `/cosponsors`, keeps the dated row's id, `removed` 0, `restored` 0 | the nil UUID is defined once (`rg -n "00000000-0000-0000-0000-000000000000" packages/ingest/src`); P4: the count recorded, and the backoff with its test only if triggered |
| AC13 | checks `presiding-officer`, `failed-items`, `indiana-votes-moved` | collect test: two legislators credited as "Mr. Speaker" in one session and chamber → listed, warn; `indiana/load/load-bill-bundle.moves.integration.test.ts`: a key removed under bill A and listed by bill B is restored under B with `movedVotes` naming A, and a key live under A still raises `load-conflict`; `indiana/command/bills-step` test: warn logged, `votesMoved` 1, `failedByKind { 'load-conflict': 1 }`; sessions-step test: `source_modified_at` = `latest_bill_update` | §4.6.5 dates and P-4 |

### 8.2 `tools/justfile-arguments.integration.test.ts`

Integration tier because it spawns processes (the M1-07 review moved such tests out of the unit tier); it touches
neither the database nor the network.
- `execFile('just', ['--set', 'node_ts', "node -e '<print argv as JSON>' --", …])` from the repo root (array argv,
  no shell of our own), asserting the printed argv for: `ingest federal --congress 119 --since 2026-09-01 --only votes
  --max-vanished 6`; `ingest indiana --bill "HB 1065" --bill SB164`; `qa --json`; `board "a b"`; `card M1-08`.
- A scan of the justfile: every recipe with parameters passes `"$@"` or `"$1"`; no line contains `{{ARGS}}`.
- The real `just qa --help` exits 0, proving the recipe reaches commander.

### 8.3 Fixtures

No new live recordings. Derived inputs are built in test code from recorded fixtures (trimmed, never fabricated):
1. senate.gov: the recorded 119-1 menu (already trimmed to vote 15) and 119-2 menu (trimmed to the recorded
   details) serve both sessions in the adapter test.
2. Congress.gov: a recorded `/cosponsors` page that lists a tracked member (e.g. an H.R. 5103 page), served without
   that member's entry for run 1 of the 3-run test and whole for run 2.
3. House Clerk: the recorded `vote_119_2_00244.xml` body served at a Clerk `roll{N}.xml` URL for the probe test.
4. Indiana: the existing client and bulk-zip fixtures; the vote-move test seeds the removed vote in the database.

The backfill records nothing (`--record-fixtures` stays unused).

### 8.4 Review checks

`just check` green; `rg -n "TODO\(M1-08\)|notWiredSenateVotesStep" packages` empty; one definition each of the nil
UUID, `TRACKED_STATE_CODE`, `BIOGUIDE_ID_PATTERN`, `MOTION_KINDS`; QA issues no write (the collect test also runs
inside `withDeletesForbidden`); no section query reads a removable table without either `notRemoved` or a comment
saying it reads removed rows on purpose.

### 8.5 Existing tests whose contract changes

The implementer updates these deliberately and names each in the implementation log:

| Tests | Change |
|---|---|
| hold tests whose manual clock sits more than 7 days after the fixture date they hold at (e.g. M1-04's H.R. 5103 hold at 06-24) | move the clock to within 7 days of the hold, and add the expiry case beside them |
| `federal/senate-step.acceptance.test.ts` ("not wired" stub) and the stub default in federal command tests | deleted / replaced by `noSenateVotesStep` |
| M1-05 menu-guard tests that expect a thrown `menu-lost-votes` and use the watermark as the stale stand-in | expect the P5 fallback; seed the previous run's `source_modified_at` |
| message assertions on M1-05's `NoTrackedMembersError`, `SourceUnavailableError` and the `item failed` log line | the survivor's wording (§1.4) |
| the M1-04 probe test that let a thrown failure continue | stops at the first failed roll (P3) |
| tests of deleted copies (`federal/senate/support/*.test.ts`, `indiana/support/*`, `bills-watermark.test.ts`) | merged into the survivors' tests or deleted as duplicates (§1.4) |

Count-shape assertions are unaffected: the S2 keys are absent when zero.

## 9. Alternatives considered

| # | Alternative | Why not |
|---|---|---|
| A1 | Widen `StepReport.counts` to `IngestRunCounts` | every test reading `report.counts.hydrated` stops compiling; padding at the seam loses nothing durable, since each scope's own row keeps its full counts |
| A2 | Move every helper, federal ones included, into `common/` (the literal reading of the TODOs) | rewrites imports in about 40 approved files and puts Congress-only rules where Indiana would see them; one copy is the goal and §1.4 delivers it |
| A3 | Keep the menu's Last-Modified in `counts` as `menuLastModifiedMs` | counts are counters; the typed column also carries Indiana's upstream freshness and can be queried |
| A4 | A generic `ingest_runs.details jsonb` with per-run lists (failures with keys, conflicts, moves) | QA derives the actionable conflicts from the database (§4.5 identity), counts carry the kinds and the logs keep the keys; revisit if M1-12's alerting needs item-level history |
| A5 | Overrides only, or fallback only (P5) | overrides alone leave the session frozen until someone notices; the fallback alone can never apply a genuine mass withdrawal or a backwards Last-Modified |
| A6 | One content-hash algorithm for every source | rewrites every stored vote of the changed sources once (breaks AC4) for no benefit: hashes are only compared within a row |
| A7 | Hold cap as a clamp (watermark never older than now − 7 days); per-scope caps; a durable retry list | the clamp gives the same window but cannot count or name what expired; no scope has shown a need for its own cap; a retry list needs a table |
| A8 | Clerk backoff by `updated_at` + 7 days, by day-number round robin, or by a per-run cap | an unchanged Clerk reload never bumps `updated_at`, so the first would retry every run after a week; round robin is opaque; a cap starves older rows. The `updateDate` rule is exact and stateless |
| A9 | QA as SQL views or a stored report table | more schema for a read-only report; TypeScript sections are typed, tested and versioned with the code |
| A10 | Thresholds in env or config | they are acceptance criteria and should be reviewed like code |
| A11 | A `just backfill` recipe (or two) | §4.6.7 |
| A12 | Change `runSenateVotesStep` to iterate sessions | rewrites the seven M1-05 step-test files and their harness for no behaviour gain; `runSenateVotesForCongress` sits beside it |
| A13 | QA `--scope`, `--limit`, `--fail-on-warn` | speculative; the JSON carries everything and consumers filter |
| A14 | A Senate `--refresh` flag | a `--since` reaching back already re-fetches every vote (M1-05 §4.6) and first runs are full passes |
| A15 | "Rows removed since the previous run, per table" (M1-10 §4.7 suggestion) | the latest run's `removed` per scope plus the REMOVALS split answer the same question without per-table snapshots |

## 10. Open questions for Dakota

1. **Where does the production Indiana first sync run before Nov 4 (target Oct 16)?** (a) *Recommended:* a
   `justus_production` database in the local Postgres container, synced from `main` now (§4.6.5), with a `pg_dump`
   kept outside the Docker volume after each sync; M5 restores it into the hosted database. (b) Provision the hosted
   production Postgres now, pulling that slice of M5 forward, and sync there. (c) Treat the dev database `justus` as
   the source of truth until M5 (no extra database; exposed to `just db-reset` and `just nuke`). Whichever you pick
   also takes the 119th federal sync before Jan 3, 2027.
2. **Do you agree to these as AC1's "agreed threshold" and the backfill's pass bar:** unresolved Indiana positions ≤
   0.5 % with no unresolved name on more than 10 votes, unresolved Indiana sponsorships ≤ 0.5 %, and zero unresolved
   federal positions and sponsorships (§1.6)?

---

## Addendum (orchestrator, 2026-10-01): decisions at gate 1

1. Production Indiana first sync runs in a `justus_production` database in the local Postgres container
   (option a), synced from `main`; a `pg_dump` is written outside the Docker volume after each sync and a copy
   kept off the laptop; M5 restores it into the hosted database. The same database takes the 119th Congress
   sync before Jan 3, 2027. `just db-reset` and `just nuke` must never touch it: the reset script's same-server
   check and the compose volume are the only things standing between it and a wipe, so the dump is mandatory.
2. Pass bar accepted as written in §1.6.

---

## Addendum (orchestrator, 2026-10-02): corrections after review

Superseding the P1 table row for `senate:votes:*`, the P1 "items never stored" paragraph, A14, §4.2 step 3, and
the "scopes are prefix-free" claims in §1.4 and §3:
- `senate:votes:*` retry path: the weekly full pass covers the latest session only; for ANY session, an explicit
  `--since <hold date>` fetches the menu unconditionally (no If-Modified-Since) and so sees every unstored menu vote.
- Items never stored stay "new" on every run that actually receives the menu (changed menu, full pass, explicit
  `--since`); a 304 run cannot see them.
- A14: an explicit `--since` fetches the menu unconditionally and plans both known votes in its window and every
  unstored menu vote.
- §4.2 step 3: the menu fetch is conditional unless this is a full pass or an explicit `--since` run.
- Scopes are not prefix-free (`indiana:bills:2018` is a prefix of `indiana:bills:2018ss1`); stale-run abandonment
  matches prefixes and is therefore only called with full, prefix-safe scopes today (`federal:`, `federal:identifiers`,
  `senate:votes:{c}-{s}`). Indiana abandonment (M1-09)
  must match exactly.
- Known residual (M1-12): QA forgets an expired hold after one clean run; `--since` is the operator remedy until a
  Senate `--refresh` exists (M1-13).
