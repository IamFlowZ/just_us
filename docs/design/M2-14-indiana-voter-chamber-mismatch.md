# M2-14 design: re-resolve Indiana voters whose upstream id is not seated in the vote's chamber (v0.1, 2026-12-19)

Card: `kanban/cards/M2-14-indiana-voter-chamber-mismatch.md`. Research: `docs/research/indiana-voter-chamber-mismatch.md`
(2026-12-19, cited below as R§n). Builds on `docs/design/M1-06-open-states.md` §3.9 (voter resolution). Figures below
come from the research and a read-only re-run of the census query on dev `justus` on 2026-12-19 (same result: 301 + 6).

## 1. Context and scope

Open States now sends Rep. Blake Johnson's person id (HD 100, `current_role.org_classification = "lower"`) on the voter
printed "Johnson" in all 301 Indiana Senate roll calls of 2026 (R§3, R§4). `resolveVotePositions` treats a person id as
authoritative and never checks it against the chamber (R§2). As a result Sen. Tyler Johnson (SD 14) has 0 live positions,
and a House member is credited with 301 Senate votes.

This card delivers:

1. **The attribution rule** in the pure resolver. When the legislator behind an upstream person id did not hold a seat in
   the vote's chamber on the vote date, the voter is re-resolved by printed name within that chamber. The result is either
   a member who was seated that day or an unresolved position that keeps the printed name. It is never the other
   chamber's member.
2. **Run reporting**: two new counts on `ingest_runs` for `indiana:bills:{S}`, and one warn log line for each override.
3. **A QA check** `indiana-voter-chamber-mismatch`. It fails on any live Indiana position credited to a legislator with
   terms but no live term in the vote's chamber on the vote date. It warns on positions credited to a legislator with no
   terms at all.
4. **Operator steps**: a `--full` re-run on dev and on the production stand-in, with expected numbers.

**Non-goals.** No migration and no new column (§3.4). No change to sponsor resolution: 0 sponsorships are credited across
chambers (R§3). No change to the M2-08 page guard (open question 2). No federal positions: senate.gov and Clerk votes key
on bioguide/LIS, which are chamber-specific already. No new CLI flag or one-off repair command, because `--full` already
re-maps every stored vote. No terms for hydrated former members (Zay); that is the people step's concern.

## 2. Module layout

All paths are under `packages/ingest/src/`. No new runtime module except the QA section; every other change edits an existing file.

| File | Change |
|---|---|
| `indiana/resolve/voter-directory.ts` | `VoterDirectoryEntry` gains `slug: string \| null` (for logs); new `findEntryByLegislatorId` |
| `indiana/resolve/resolve-vote-positions.ts` | the chamber rule in the person-id path; method `chamber-name`; reason `not-seated-in-chamber` |
| `indiana/load/read-voter-directory.ts` | selects `legislators.slug` |
| `indiana/command/bills-step.ts` | `withUnloadedRoster` sets `slug: null`; tallies and logs `chamberCorrections` |
| `indiana/map/map-vote.ts` | `voter_key` rule for the new reason; `MappedVote.chamberCorrections` |
| `indiana/map/map-bill.ts` | `BillBundle.chamberCorrections` (concatenated from kept votes) |
| `indiana/load/reresolve-unresolved.ts` | does not apply a `chamber-name` resolution (it cannot re-key, §4.3) |
| `indiana/command/indiana-report.ts` | `positionsChamberCorrected`, `positionsChamberUnattributed` on `IndianaBillsRunCounts` and `EMPTY_BILLS_COUNTS` |
| `indiana/constants.ts` | `VOTER_CHAMBER_CORRECTED_LOG_MESSAGE` |
| `indiana/map/fixtures/stored-in-2026-senate-rc-2.json` | **new** recorded fixture from dev `bills.raw` + `votes.raw` (§8.2) |
| `indiana/test-support/recorded-fixtures.ts` | `recordedStoredSenateVoteBill()`; recorded entries get `slug: null` |
| `qa/sections/voter-chamber-mismatch.ts` | **new**: SQL read plus pure `summarizeVoterChamberMismatches` |
| `qa/qa-report.ts` | id in `QA_CHECK_IDS` after `indiana-voter-name-concentration`; `QaVoterChamberMismatch`; `QaReport.voterChamberMismatches` |
| `qa/evaluate-qa-checks.ts` | `indianaVoterChamberMismatch` check; fix the "19 checks" doc text |
| `qa/collect-qa-report.ts`, `qa/render-qa-report.ts`, `qa/testing/qa-report-builders.ts` | wire the section (`VOTER CHAMBER` block); default `[]` |

## 3. Public interfaces

### 3.1 Directory entry and lookup (`voter-directory.ts`)

```ts
export interface VoterDirectoryEntry {
  // ...existing fields unchanged...
  /** `legislators.slug`; null for dry-run placeholders and test-built entries. Used in log lines only. */
  readonly slug: string | null;
}

/** The entry with this legislator id, or null. */
export function findEntryByLegislatorId(
  directory: VoterDirectory,
  legislatorId: string,
): VoterDirectoryEntry | null;
```

`heldSeatOn`, `isEligibleInChamber` and `resolveName` do not change.

### 3.2 Resolution vocabulary (`resolve-vote-positions.ts`)

```ts
export const POSITION_RESOLUTION_METHODS = [
  'person-id', 'alias', 'generated', 'family-name', 'presiding-officer', 'previous',
  /** The upstream id's legislator was not seated in the vote's chamber that day; the printed name named a member who was. */
  'chamber-name',
] as const;

export const POSITION_UNRESOLVED_REASONS = [
  'unknown-person-id', 'no-match', 'ambiguous', 'presiding-officer-undetermined', 'duplicate-legislator',
  /** The upstream id's legislator was not seated in the vote's chamber that day, and the printed name named no seated member uniquely. */
  'not-seated-in-chamber',
] as const;
```

`PositionResolution`, `VoteResolutionInput` and the `resolveVotePositions` signature are unchanged; `votedOn` is already
an input. Step 1 of the doc comment changes as follows:

```ts
/**
 *  1. a person id: unknown → 'unknown-person-id' (never falls through to names). Known → the chamber rule
 *     ({@link resolvePersonIdInChamber}): kept when its legislator held a seat in the vote's chamber on the
 *     vote date, or when the printed name resolves to that same legislator; otherwise the printed name decides.
 */
function resolvePersonIdInChamber(
  directory: VoterDirectory,
  position: { readonly voterName: string; readonly voterPersonId: string },
  chamber: Chamber,
  votedOn: string,
): PositionResolution;
```

**The rule.** Let `entry` be the directory entry for the upstream id.

| # | Condition | Result |
|---|---|---|
| a | `heldSeatOn(entry, chamber, votedOn)` | resolved `entry`, method `person-id` (today's behaviour) |
| b | `resolveName(directory, voterName, chamber)` resolves to `entry` itself | resolved `entry`, method `person-id`. The name agrees with upstream, so our term dates are the suspect; QA fails on it (§4.4) |
| c | the name resolves uniquely to another legislator `target`, and `heldSeatOn(target, chamber, votedOn)` | resolved `target`, method `chamber-name` |
| d | otherwise, and `entry.terms.length === 0` (seat unknown: a hydrated former member such as Zay) | resolved `entry`, method `person-id`. No evidence contradicts upstream; QA warns (§4.4) |
| e | otherwise (name ambiguous, no match, or `target` not seated that day) | unresolved, reason `not-seated-in-chamber` |

Step 5 (`markDuplicateLegislators`) still runs over everything. If a corrected `target` already holds another position on
the same roll call, both positions become `duplicate-legislator`, which fails closed.

Requiring `target` to be seated in (c) means the rule never writes a position that the QA check would then fail. The
`resolveName` call is not date-aware (R§5 caveat), so the date test on `target` covers that gap.

### 3.2a Amendment after testing (orchestrator, 2026-12-19)

> **Narrowed by M2-21 (2026-12-22):** the open-first-term allowance applies only to a term whose `start_source` is `derived`. A published start is a date a source states, so a vote before it is not this legislator's in that seat. One shared predicate (`indiana/resolve/open-first-term-allowance.ts` and `-sql.ts`) replaces the hand-mirrored copies; see `docs/design/M2-21-published-term-starts.md`.

Tester defect D1: `heldSeatOn` and the QA SQL used derived term start dates, so a database first synced after the
2026 election (every Indiana term starts 2026-11-04) left Senate "Johnson" unresolved and failed QA on 49 of 50
positions of `in:2026:senate:rc:2`. Fix adopted: **a legislator's earliest live term overall is treated as
open-ended backwards** (`heldSeatOnWithOpenFirstTerm` in `voter-directory.ts`; `end_on` still bounds it; later terms
keep their starts; the QA SQL applies the same rule so the two agree). "Overall", not per chamber, so a mover's House
id on a pre-move Senate vote is still rejected. `heldSeatOn` itself is unchanged for the presiding-officer elimination.

**Known limitation (review finding 1).** On a database first synced after the election, derived starts cannot
distinguish "wrong-chamber id" from "mover in their old chamber": with a freshman namesake in the old chamber, rule (c)
can credit the mover's pre-move vote to the freshman, and QA cannot catch it because the freshman's first term is also
open backwards. Continuously synced databases keep the mover's closed term and are not affected; dev and the production
stand-in have no movers and terms from 2025-11-18. **Operator rule: never rebuild production from a post-election fresh
sync; restore from a dump (`just dump-production`, M2-10 restore) instead.** Follow-up card M2-17 backfills real term
history from Open States people data and adds a QA warning for positions seated only through this allowance.

### 3.3 Mapper output (`map-vote.ts`, `map-bill.ts`)

```ts
/** One position whose upstream person id the chamber rule overrode. Names and slugs only (for the log). */
export interface VoterChamberCorrection {
  readonly voteSourceId: string;
  readonly chamber: Chamber;
  readonly votedOn: string;
  readonly voterName: string;
  /** The upstream id's legislator: slug, else display name. */
  readonly fromLegislator: string;
  /** The member the printed name resolved to (slug, else display name); null = left unresolved. */
  readonly toLegislator: string | null;
}

export interface MappedVote {
  // ...existing...
  readonly chamberCorrections: readonly VoterChamberCorrection[];
}
export interface BillBundle {
  // ...existing...
  /** Of the kept votes (a dropped duplicate vote contributes none). */
  readonly chamberCorrections: readonly VoterChamberCorrection[];
}
```

`mapVoteRecord` creates one correction for each position resolved by `chamber-name` (with `toLegislator` set) or left
unresolved as `not-seated-in-chamber` (with `toLegislator: null`). `fromLegislator` comes from
`resolveByPersonId(context.directory, position.voterPersonId)`. If that entry is missing, or `voterPersonId` is null, the
state is impossible: `throw new Error(...)` (§5).

**`voter_key` rule** (the mapper's doc comment is updated to match):

```ts
const voterKey =
  resolution.kind === 'resolved'
    ? resolution.personId                                   // chamber-name → the target's canonical id
    : resolution.reason === 'not-seated-in-chamber'
      ? `name:${normalizeNameKey(position.voterName)}`      // never key on an id we rejected
      : (position.voterPersonId ?? `name:${normalizeNameKey(position.voterName)}`);
```

### 3.4 Run counts (`indiana-report.ts`)

```ts
export interface IndianaBillsRunCounts extends IngestRunCounts {
  // ...existing...
  /** M2-14. Positions in this run's loaded bills re-attributed by the chamber rule (mapping-level: re-reported on every run while upstream stays wrong). */
  readonly positionsChamberCorrected: number;
  /** M2-14. Positions whose upstream id the chamber rule rejected and whose printed name named no seated member: left unresolved. */
  readonly positionsChamberUnattributed: number;
}
```

Both counts are required numbers that start at 0 in `EMPTY_BILLS_COUNTS`. QA parses `counts` leniently (R§6), so older
runs without the keys still parse. `describeCounts` already prints non-zero counts, so no renderer change is needed.

**Schema changes: none.** The card's goal wording asks to "record the override in the position's raw/notes", but
`vote_positions` has no such column (R§1), and adding one is not needed. The override can be reconstructed exactly:
`votes.raw.payload.votes[].voter.id` keeps upstream's id per printed name, `vote_positions.legislator_id` keeps ours, and
any difference between them is an override. The run counts and log lines record when an override happened. A column would
duplicate `votes.raw` and cost a migration plus a backfill question for every non-Indiana writer (open question 1).

### 3.5 Log line (`constants.ts`, `bills-step.ts`)

```ts
export const VOTER_CHAMBER_CORRECTED_LOG_MESSAGE =
  'Indiana voter re-attributed: the upstream person was not seated in the vote chamber that day';
```

After a successful load (or in a dry run, after mapping), each `VoterChamberCorrection` is logged once at `warn` with the
fields `{ voteKey, chamber, votedOn, voterName, fromLegislator, toLegislator }`. These are slugs, display names and keys
only, never internal ids, matching the M1-06 logging rule. A `--full` run against today's upstream writes 301 such lines,
which is intended: each one marks a position where upstream is wrong.

### 3.6 QA (`qa-report.ts`, `sections/voter-chamber-mismatch.ts`)

```ts
export const QA_VOTER_CHAMBER_MISMATCH_KINDS = [
  /** Has live terms, none in the vote's chamber covering the vote date: fail. */
  'not-seated',
  /** No live term at all (hydrated former member): seat unknown, warn. */
  'no-terms',
] as const;
export type QaVoterChamberMismatchKind = (typeof QA_VOTER_CHAMBER_MISMATCH_KINDS)[number];

/** Live Indiana positions credited to a legislator not seated in the vote's chamber on the vote date. */
export interface QaVoterChamberMismatch {
  readonly session: string;
  readonly chamber: Chamber;
  readonly voterName: string;
  readonly legislatorSlug: string;
  readonly legislatorName: string;
  readonly kind: QaVoterChamberMismatchKind;
  readonly positions: number;
  readonly votes: number;
}

export interface QaReport {
  // ...existing...
  /** M2-14. Sorted by kind, session, chamber, voter name, slug. */
  readonly voterChamberMismatches: readonly QaVoterChamberMismatch[];
}

// sections/voter-chamber-mismatch.ts
/** Pure: row → kind, deterministic order. */
export function summarizeVoterChamberMismatches(
  rows: readonly VoterChamberMismatchRow[],
): readonly QaVoterChamberMismatch[];
export async function readVoterChamberMismatches(
  executor: DatabaseExecutor,
): Promise<readonly QaVoterChamberMismatch[]>;
```

The SQL follows the live-position convention used in `presiding-officer.ts`:

```sql
select s.identifier as session, v.chamber::text as chamber, p.voter_name,
       l.slug as legislator_slug, l.display_name as legislator_name,
       exists (select 1 from terms t where t.legislator_id = l.id and t.removed_at is null) as has_live_terms,
       count(*)::int as positions, count(distinct v.id)::int as votes
  from vote_positions p
  join votes v on v.id = p.vote_id and v.removed_at is null and v.source = 'openstates'
  join legislative_sessions s on s.id = v.session_id
  join legislators l on l.id = p.legislator_id
 where p.removed_at is null
   and not exists (select 1 from terms t
                    where t.legislator_id = p.legislator_id and t.removed_at is null
                      and t.chamber = v.chamber and t.start_on <= v.voted_on
                      and (t.end_on is null or v.voted_on <= t.end_on))
 group by 1, 2, 3, 4, 5, 6
```

The check works as follows:

- id: `indiana-voter-chamber-mismatch`.
- status: `fail` if any entry is `not-seated`; otherwise `warn` if any entry is `no-terms`; otherwise `pass`.
- observed: an entry looks like `2026 senate 'Johnson' → blake-johnson: 301 positions on 301 votes`, and `no-terms`
  entries carry the suffix ` (no terms)`. With no entries, observed is `every live Indiana position is credited to a
  member seated in the vote's chamber that day`.
- expectation: `no live Indiana position credited to a legislator without a live term in the vote's chamber on the vote
  date (fail); none credited to a legislator with no terms at all (warn)`.

Unresolved positions (`legislator_id` null) are out of scope here; `indiana-voters-resolved` already covers them.
`QA_REPORT_SCHEMA_VERSION` stays 1 because the change only adds a field.

## 4. Data flow

### 4.1 API and bulk loads (every mode: incremental, `--full`, `--bill`, `--from-bulk`)

1. The bills step builds the directory from `readVoterDirectoryEntries`, which now carries `slug` (dry run: placeholders
   with `slug: null`).
2. `mapBillRecord` → `mapVoteRecord` → `resolveVotePositions`. Each position with an upstream id goes through the rule in
   §3.2. A bulk CSV `voter_id` becomes the same `voterPersonId` (R§2), so `--from-bulk` gets the rule with no extra code.
3. `mapVoteRecord` builds rows (with the `voter_key` rule) and `chamberCorrections`. `mapBillRecord` concatenates the
   corrections of kept votes.
4. `loadBillBundle` is unchanged. `replaceChildSet(vote_positions)` keyed by `voter_key` marks the Blake-keyed row
   `removed_at` and inserts the Tyler-keyed row, or **restores** it in place. On dev, Tyler's 301 Senate rows still exist
   with `removed_at` set from the 2026-12-11 refresh (R§3), so they come back with their original ids.
5. `processBillRecord`, after a successful load (or in a dry run), adds `positionsChamberCorrected` and
   `positionsChamberUnattributed` and writes one warn log line per correction. A bill that fails to map or load
   contributes nothing.

### 4.2 Incremental (`--since`)

Nothing about the window changes. Incremental runs re-map only the bills they fetch, so the rule applies to new and updated
bills from the next run on. Stored votes on bills that have not changed are corrected only by a run that re-maps them:
`--full` (the weekly rescan, M1-06), `--bill`, or `--from-bulk`. This is why the operator steps (§11) use `--full`.

### 4.3 DB-only re-resolution (`reresolvePositions`)

`reresolvePositions` uses the same `resolveVotePositions`, so the rule applies there too, but it can only fill
`legislator_id` on rows that are null; it never changes `voter_key`. One change: **a `chamber-name` resolution is not
applied there** (`continue`, same as a non-resolved result). Applying it would write a legislator whose `source_id`
differs from the row's `ocd-person/` `voter_key`. That breaks the invariant that every live Open States position has
`voter_key = legislators.source_id` (0 differ today, R§2), and a later load would create a second row for the same voter.
The row stays null and counted in `positionsUnresolved` until the next load of its bill re-keys it. This affects only a
former member hydrated after the load whose id turns out not to be seated in the vote's chamber; dev has no such row.
Rows keyed `name:<key>` (including the new `not-seated-in-chamber` rows) resolve by name there as they do today.

### 4.4 QA

`collectQaReport` reads `readVoterChamberMismatches` inside the existing `repeatable read, read only` transaction (after
`readPresidingOfficerCredits`). `evaluateQaChecks` adds the check to its `Record<QaCheckId, …>` map, and the renderer adds a
`VOTER CHAMBER` section listing the entries.

## 5. Error taxonomy

| Situation | Handling |
|---|---|
| Upstream id's legislator not seated; name settles it | typed result: `resolved` / `chamber-name`, counted, logged at warn |
| Upstream id's legislator not seated; name does not settle it | typed result: `unresolved` / `not-seated-in-chamber`; existing `unresolved-voter` issue; counted in `positionsChamberUnattributed` and `positionsUnresolved` |
| Corrected target collides with another position on the roll call | typed result: both `duplicate-legislator` (existing step 5) |
| No terms at all | typed result: `person-id` kept (rule d); surfaced by the QA warn |
| `chamber-name` / `not-seated-in-chamber` but no `voterPersonId`, or its entry is missing from the directory, or `findEntryByLegislatorId` finds no `target` | programmer error: `throw new Error('mapVoteRecord: …')` naming the vote key. The resolver only produces these from a known entry |
| QA row fails its zod schema | existing `selectRows` behaviour (throws) |

No new error class or code. Every outcome here is expected data and is modelled as a result, except the impossible
states above.

## 6. Idempotency, rate limits, and retries

- **Idempotent.** The rule is a pure function of (directory, payload). A second `--full` over the same upstream produces
  identical position sets, so `replaceChildSet` reports them `unchanged` with 0 removed and 0 restored. Table digests in
  `just qa` stay equal (`rerun-noop` tests keep passing).
- **Re-reported counts.** `positionsChamberCorrected` is a mapping-level count, so it reads 301 on every `--full` until
  upstream fixes the id. That is the signal that upstream is still wrong; database movement shows up in
  `removed`/`restored`.
- **Upstream flip-flop** (R§4 drift). If upstream reverts to Tyler's id on Senate "Johnson", rule (a) keeps it, nothing
  moves, and the count drops to 0. If upstream puts Tyler's id on House "Johnson" again (as in September), the rule
  re-attributes it to Blake by name (`'johnson'` family-name, House-eligible: Blake only). The rule is symmetric.
- **Voter-key choice.** `voter_key` remains the resolved legislator's canonical id. Correcting an attribution therefore
  removes and inserts (or restores) a row instead of updating `legislator_id` under a stale key, which keeps the
  `voter_key = source_id` invariant and the `unique (vote_id, voter_key)` meaning ("one row per voter"). Rejected ids
  never become keys (`name:<key>` instead), so a later upstream fix re-keys name → person id, a category the QA removals
  section already classifies as a re-key.
- **Rate limits.** No new requests. A `--full` costs the same as today (the 2026-12-11 run used 47 bills + 4 people + 1
  sessions = 52 requests, R§1/ingest_runs). Two databases come to about 104 of the 250/day default tier.

## 7. Configuration

None. There are no new env vars or flags. The rule is always on and has no off switch, because an off switch would only
re-enable wrong attributions.

## 8. Test plan

### 8.1 Acceptance criteria → tests

| Criterion | Test | Kind | Fixtures |
|---|---|---|---|
| AC1: re-resolved by name within the chamber, or unresolved with the printed name; never the other chamber's member | `resolve-vote-positions.test.ts`, new `describe('chamber rule')` over a constructed directory (Blake: house term 2025-11-18..; Tyler: senate 2025-11-18..; two Senate Walkers; a no-terms Zay; a member with a closed House term then an open Senate term). Cases: (a) seated id kept; (b) House id on Senate "Johnson" → Tyler `chamber-name`; (c) House id on Senate "Walker" with two seated Walkers → `not-seated-in-chamber`; (d) no name match → `not-seated-in-chamber`; (e) name resolves to the same legislator although terms say not seated → kept `person-id`; (f) target found but its term starts after the vote → `not-seated-in-chamber`; (g) vote on `start_on` is seated, vote on `end_on + 1` is not; (h) chamber mover voting in the House before the move → kept; (i) no-terms id: name → self kept, ambiguous kept, unique other seated → `chamber-name`; (j) corrected target also present under its own id → both `duplicate-legislator`; (k) unknown id still `unknown-person-id` (existing test at :307 unchanged); (l) presiding-officer elimination still works when another position was corrected | unit | none (constructed) |
| AC1 (keys and rows) | `map-vote.test.ts`: `chamber-name` → `voterKey` = Tyler's id, `legislatorId` = Tyler, one correction with from/to slugs; `not-seated-in-chamber` → `voterKey` `name:johnson`, `legislatorId` null, correction with `toLegislator: null`, one `unresolved-voter` issue `(not-seated-in-chamber)`; missing entry throws | unit | none |
| AC1 on real data | `map-vote.recorded.test.ts` (new): parse `stored-in-2026-senate-rc-2.json`, `toBillRecordFromApi`, `mapBillRecord` with `recordedDirectoryEntries()` plus a no-terms entry for `RECORDED_FORMER_MEMBER_ID` (Zay) → "Johnson" credited to `recordedLegislatorId(Tyler)` with key Tyler's id; "Zay" credited to Zay; `chamberCorrections` has exactly one entry; no position credited to Blake | unit | **new** `indiana/map/fixtures/stored-in-2026-senate-rc-2.json` |
| AC1 through `--from-bulk` | `assemble-bulk-bill-records.test.ts` or `map-vote.test.ts`: a bulk-shaped record (person id from `voter_id`, no `voter` object) on a Senate vote with Blake's id → Tyler | unit | existing bulk trimmed zip rows (their "Johnson" carries Tyler's id; the test swaps in Blake's id via the record, not the fixture, and says so) |
| AC1 in `reresolvePositions` | `reresolve-unresolved.integration.test.ts`: a null row keyed by a hydrated id not seated in the chamber, whose name uniquely matches a seated member → stays null, `positionsResolved` 0, `voter_key` unchanged; a `name:johnson` row on a Senate vote → Tyler | integration | inline |
| AC1 + counts on a re-run | `chamber-correction.integration.test.ts` (new, `indiana/command/`): `runHarnessedIngest` with `createFakeOpenStates({ bills: () => [[SCR 1 DTO from the fixture]] })` and `--full`. Then simulate today's dev state by SQL (mark Tyler's row removed, insert a live Blake row keyed by Blake's id). Then `--full` again: Blake row `removed_at` set, Tyler row restored with the same id, `positionsChamberCorrected` 1, `positionsChamberUnattributed` 0, positions removed 1 and restored 1. A capturing logger sees one `VOTER_CHAMBER_CORRECTED_LOG_MESSAGE` line with `fromLegislator: 'blake-johnson'`, `toLegislator: 'tyler-johnson'` and no uuid. A third `--full` is a no-op on positions (0 removed, 0 restored) and `positionsChamberCorrected` is 1 again. A `--dry-run` reports `positionsChamberCorrected` 1 and writes nothing | integration | the new fixture; recorded roster (both Johnsons); Zay via `knownPeople` (hydrated, no terms) |
| AC2: QA check, fail on cross-chamber | `pure-sections.test.ts`: `summarizeVoterChamberMismatches` (kind from `has_live_terms`, order). `evaluate-qa-checks.test.ts`: no entries → pass; only `no-terms` → warn; any `not-seated` → fail; observed/expectation text. `qa-checks.boundaries.acceptance.test.ts`: id list includes the new id in order. `render-qa-report.test.ts`: `VOTER CHAMBER` section | unit | builders |
| AC2 (SQL) | `qa-sections.acceptance.integration.test.ts`: a House member on a Senate vote → `not-seated`; a no-terms member → `no-terms`; ignored: removed position, removed vote, federal vote, unresolved position, removed term (counted as no live term), vote on `end_on` (seated) vs `end_on + 1` (flagged) | integration | inline |
| AC2 after the fix | in `chamber-correction.integration.test.ts`: `collectQaReport` before the second run shows `fail` (Blake, 1 position); after it, the check is `warn` (Zay, no terms) and has no `not-seated` entry | integration | as above |
| AC3: dev re-run recorded in the card | operator step §11 (manual), with numbers from §11.2 | manual | none |

Existing tests that build `VoterDirectoryEntry` literals gain `slug: null` (`voter-directory*.test.ts`,
`resolve-vote-positions*.test.ts`, `map-vote.acceptance.test.ts`, `reresolve-unresolved.integration.test.ts`,
`recorded-fixtures.ts`). `rerun-noop` and `no-op-rerun` integration tests must keep passing unchanged.

### 8.2 Fixture to record

The fixture is `packages/ingest/src/indiana/map/fixtures/stored-in-2026-senate-rc-2.json`, the real stored payloads of
vote **`in:2026:senate:rc:2`** (SCR 1, 2025-11-18, 50 positions). It is taken from dev `justus` with a read-only query and
makes no Open States request. It is the only recorded copy of the current wrong payload (R§7), and it covers both cases in
one roll call: "Johnson" carries Blake's id, and "Zay" is the no-terms former member. Its date equals Tyler's `start_on`,
so it also exercises the term boundary. The test does not trim positions, because counts must match positions for the
elimination rule. The bill payload is small (6 KB), so the file is about 24 KB.

```sh
docker exec just_us_postgres psql -U justus -d justus -Atc "
  select jsonb_build_object(
    'version', 1,
    'recordedAt', to_char(v.updated_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'),
    'recordedFrom', 'justus dev: bills.raw.payload and votes.raw.payload (adapter openstates-api-v3) of in:2026:senate:rc:2; no new request',
    'bill', b.raw->'payload',
    'vote', v.raw->'payload')
  from votes v join bills b on b.id = v.bill_id
  where v.source = 'openstates' and v.source_id = 'in:2026:senate:rc:2'" \
| jq . > packages/ingest/src/indiana/map/fixtures/stored-in-2026-senate-rc-2.json
```

`recordedStoredSenateVoteBill()` parses `{ ...bill, votes: [vote] }` with the existing bill DTO schema, so the fixture
is checked against the same zod boundary as live responses.

## 9. Alternatives considered

- **Trust `voter.current_role.org_classification`.** Rejected: it is the person's role today, not on the vote date. It is
  absent for former members and in bulk CSV rows, and it is upstream data, the same data that is wrong here.
- **`isEligibleInChamber` (any term, any date) instead of `heldSeatOn`.** Rejected: it is not date-aware, so a member who
  moved chambers would pass in both. The QA check tests seats by date, so the rule must as well.
- **A post-pass over all positions (extend `reresolvePositions`, or a new repair command).** Rejected: re-keying outside
  `replaceChildSet` would duplicate set-replacement logic, and `--full` already re-maps every stored vote for about 52
  requests.
- **Keep the upstream id as `voter_key` and change only `legislator_id`.** Rejected: it breaks `voter_key =
  legislators.source_id`, Tyler's removed rows would never be restored, and a later upstream fix would add a second row
  for the same voter.
- **A `vote_positions.raw`/`resolution_note` column.** Rejected: it needs a migration, duplicates `votes.raw`, and nothing
  reads it (§3.4).
- **Cross-check every person id against the printed name.** Rejected: an ambiguous name would demote ids that are
  correct (the Smiths and Millers in the House) to unresolved, which is a much larger change in behaviour.
- **One-off SQL fix.** Rejected: upstream re-sends the wrong id on the next refresh.

## 10. Design rules applied

- The rule lives in the pure resolver, which is the one place every path (API, bulk, re-resolution) already goes through.
- It fails closed: an override needs a unique name match and a seated target. Anything else stays unresolved with the
  printed name.
- Nothing is deleted. Moved attributions become `removed_at` plus insert or restore under set replacement.
- Run counts and structured logs carry names and slugs only.
- QA reads live rows under live parents only.

## 11. Operator steps after merge

**Do not rebuild production from a fresh post-election sync** (see §3.2a); restore from a dump, then run the commands below.

### 11.1 Commands

```sh
just qa                                        # before: expect FAIL on indiana-voter-chamber-mismatch
just ingest indiana --session 2026 --full      # ≈ 52 Open States requests
just qa                                        # after: expect WARN (Zay, no terms) only
```

Run the same on the production stand-in. **Dakota runs that one; agents never connect to `justus_production`.** Take a
`just dump-production` first, then point `DATABASE_URL` at `justus_production` as in earlier production runs. Both runs
together come to about 104 of the 250-request default daily tier, so check `budget` in the run report before the second
run. If a run stops with exit 75, run it again after the reset time printed in the report.

### 11.2 Expected numbers on dev (if upstream still sends Blake's id)

| Measure | Before | After |
|---|---|---|
| QA `indiana-voter-chamber-mismatch` | fail: `2026 senate 'Johnson' → blake-johnson: 301 positions on 301 votes`; `'Zay' → andy-zay (no terms): 6 on 6` | warn: Zay 6 on 6 only |
| bills run `positionsChamberCorrected` / `positionsChamberUnattributed` | (no key) | 301 / 0 |
| bills run positions removed / restored | | ≥ 301 / ≥ 301 (plus any genuine upstream changes since 2026-12-11) |
| Tyler Johnson live Senate positions | 0 | 301 (restored rows, original ids) |
| Blake Johnson live Senate positions / total | 301 / 689 | 0 / 388 |
| `indiana-voters-resolved` | unchanged | unchanged (0 unattributed) |

If upstream has fixed the id in the meantime, `positionsChamberCorrected` is 0 and the same rows move anyway. Record which
case happened in the card. The production stand-in's figures may differ (R§8); record them as observed. A second `--full`
right after should show 0 positions removed and 0 restored, which demonstrates idempotency.

Verification SQL (dev, read-only):

```sql
select l.slug, v.chamber, count(*) from vote_positions p
  join votes v on v.id = p.vote_id and v.removed_at is null and v.source = 'openstates'
  join legislators l on l.id = p.legislator_id
 where p.removed_at is null and l.slug in ('tyler-johnson', 'blake-johnson')
 group by 1, 2 order by 1, 2;
```

## 12. Open questions for Dakota

These are deduplicated against research questions 1–8, which this design answers: Q1 §3.2 and §4.1; Q2 rule (d); Q3 rule
(e) and the `voter_key` rule; Q4 §3.4; Q5 §3.4; Q6 §3.6; Q7 §4.2 and §11; Q8 §8.2.

1. **Override record without a column.** The card's goal says to record the override "in the position's raw/notes". This
   design records it as two `ingest_runs` counts plus one warn log per override, and relies on `votes.raw` (upstream id)
   versus `vote_positions.legislator_id` (ours) to reconstruct any single case. **Recommendation: accept, no migration.**
2. **M2-08's unlinked-name guard.** The card says the guard "then has nothing to guard". **Recommendation: leave it in
   place.** It is a cheap defence if upstream invents a new case the QA check catches only after a load, and removing it
   belongs to an M2-08 follow-up, not this card.
3. **The standing Zay warn.** After the fix, the check warns on Andy Zay's 6 positions. He is a hydrated former member
   with no terms, and upstream's id for him is plausibly right. **Recommendation: accept it as an explained warn
   recorded in the card. File a people-step card to give hydrated former members terms only if a second no-terms voter
   appears.**
