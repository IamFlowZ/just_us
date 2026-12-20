# M2-13 — Digest QA: deferred bills are counted, not failed

Card: `kanban/cards/M2-13-digest-qa-deferred-bills.md` · depends on M2-11 (`docs/design/M2-11-indiana-digests.md`)
Status: design, awaiting gate 1. Designer, 2026-12-20.

## Verified facts

Checked in code on `main` (7ecb981) and with read-only SQL against the **dev database `justus`** only. I did not
open `justus_production` and made no Open States requests.

1. **Option (b) is already how the loader works.** `loadBillBundle`
   (`packages/ingest/src/indiana/load/load-bill-bundle.ts:261-276`) writes the version set (`replaceChildSet(billVersions)`)
   and *then*, in the same transaction, calls `reconcileIndianaDigest` with
   `latestVersionKey: latestVersionKey(bundle.versions)`. The reconciler returns `deferred` only when that key is
   `null` (`reconcile-indiana-digest.ts:179-181`), which means the bill has **no live version after this run's own
   version set was written**. No ordering gap exists inside the run, so there is nothing to attach later in the same
   run. A deferred bill gets its digest on the first later run whose bundle carries a version: stream U, the weekly
   rescan, `--bill` or `--full`.
2. **The QA SQL treats deferred as broken.** `packages/ingest/src/qa/sections/digests.ts:87-88` counts
   `has_source_digest and not current_on_latest` as `source_digest_not_current`. A bill with no live version always
   has `current_on_latest = false`, so it is counted. `evaluate-qa-checks.ts:194-214` fails the check whenever
   `sourceDigestNotCurrent > 0`. `qa` exits 3 on a failed check and 0 on a warn (`packages/ingest/src/commands/qa.ts:8-9,28`).
3. **Run counts.** `digest-tally.ts:60-63` puts `deferred` into `digestsUnattached`, together with `ceded` and
   `not-provided`.
4. **Dev numbers (2026-12-20).** These come from the QA query plus `has_live_version = exists (select 1 from
   bill_versions bv where bv.bill_id = b.id and bv.removed_at is null)`:

   | session | bills | `has_source_digest and not current_on_latest` (today's failure count) | deferred (source digest, no live version) | not current **with** a live version | bills with no live version at all |
   |---|---|---|---|---|---|
   | 2026 | 935 | 0 | **0** | 0 | 0 |

   Live versions per bill: min 1, max 6. The last `indiana:bills:2026` run (2026-12-20, succeeded) had
   `digestsUnattached = 0`. `just qa --json` on dev: `indiana-digest-coverage` **pass**, "697 of 759 … (91.831%);
   62 without one upstream (62 vehicle bills, 0 others); resolutions 174 of 176", `sourceDigestNotCurrent 0`.
5. **What the next `--full` does to deferred bills.** On dev there are none, so nothing changes. In general, for a
   deferred bill: if the new bundle has a version, the reconciler inserts the digest on it (`inserted`). If it
   still has no version, the result is `deferred` again and nothing is written. The run cannot fix the bill any
   sooner than upstream does.
6. **When this will happen in practice.** It needs a bill whose Open States record has abstracts but no versions.
   That is likeliest in the first hours after an introduction in the 2027 session (opens 2027-01). It never occurs
   in the stored 2026 data. I cannot verify the size of that window without live requests (open question 2).

## 1. Context and scope

Choice: **(a)**. QA counts deferred bills separately, names them, and **warns** instead of failing. Option (b) needs
no code because the loader already reconciles after writing versions, in the same transaction (fact 1). The
digest goes missing because upstream has no version yet, not because of anything we do. So the only correct fix is
on the QA side.

Delivers:
- `readIndianaDigestCoverage` splits today's "source digest, not current" population in two:
  - `sourceDigestNotCurrent`: has a live version, no current digest on the latest one. **Still fails.**
  - `sourceDigestDeferred`: has no live version. Counted and listed; **warns**.
- `indiana-digest-coverage` and the text report show the new count and examples.
- A unit test and an integration test for the deferred case (AC3).

Non-goals:
- No loader change, no new run count. `digestsUnattached` keeps its meaning.
- The coverage ratio and threshold do not change (AC2).
- No age limit on deferral (open question 1).
- `multipleCurrentDigests`, vehicle-bill and resolution logic stay as they are.

## 2. Module layout

All edits are to existing files. No new production files.

- `packages/ingest/src/qa/qa-report.ts`: `QaDigestCoverage` gains `sourceDigestDeferred` and `examples.sourceDigestDeferred`; `sourceDigestNotCurrent` doc narrowed.
- `packages/ingest/src/qa/sections/digests.ts`: adds `has_live_version` to `bill_facts`; splits the count and examples.
- `packages/ingest/src/qa/evaluate-qa-checks.ts`: the warn branch also fires on deferred bills; new remedy constant.
- `packages/ingest/src/qa/render-qa-report.ts`: a `deferred` column and a `deferred (no version yet)` example line.
- `packages/ingest/src/qa/testing/qa-report-builders.ts`: `digestCoverage()` defaults the new fields to `0` / `[]`.
- Tests: see §8 (one new integration test file, additions to existing unit files).

## 3. Public interfaces

```ts
// qa/qa-report.ts — QaDigestCoverage (the changed members only)
export interface QaDigestCoverage {
  // … unchanged members …
  /**
   * Any type: the stored source payload has a real digest and the bill has at least one live version, but no
   * current lsa row sits on its latest live version. A loader defect or an ambiguous digest: the check fails.
   */
  readonly sourceDigestNotCurrent: number;
  /**
   * Any type: the stored source payload has a real digest but the bill has no live version, so the loader
   * deferred it (M2-11 outcome `deferred`). The first run that sees a version attaches it: the check warns.
   */
  readonly sourceDigestDeferred: number;
  readonly multipleCurrentDigests: number;
  /** First 25 identifiers per anomaly. */
  readonly examples: {
    readonly sourceDigestNotCurrent: readonly string[];
    readonly sourceDigestDeferred: readonly string[];
    readonly multipleCurrentDigests: readonly string[];
    readonly nonVehicleWithoutSourceDigest: readonly string[];
  };
}
```

```ts
// qa/evaluate-qa-checks.ts
/** What to do about a deferred digest: nothing unless it persists. */
const DIGEST_DEFERRED_REMEDY =
  'upstream has a digest but no bill version yet; the next run that sees a version attaches it; if a bill stays listed after the weekly rescan, check its versions upstream';
```

`readIndianaDigestCoverage(executor): Promise<readonly QaDigestCoverage[]>` keeps its signature.
`QA_REPORT_SCHEMA_VERSION` stays `1`: the JSON change adds keys, and `sourceDigestNotCurrent` only gets narrower.
Nothing outside `packages/ingest/src/qa/` reads the field (`rg` on `packages/` and `tools/`).

### SQL change (`sections/digests.ts`)

Add to `bill_facts`:

```sql
exists (select 1 from bill_versions bv
         where bv.bill_id = b.id and bv.removed_at is null) as has_live_version,
```

This is the same predicate as the reconciler's `latestVersionKey === null`. After the replace, the incoming
version set is exactly the live set.

Replace the `source_digest_not_current` pair and add the deferred pair:

```sql
(count(*) filter (where has_source_digest and has_live_version and not current_on_latest))::int
  as source_digest_not_current,
(count(*) filter (where has_source_digest and not has_live_version))::int
  as source_digest_deferred,
…
(array_agg(identifier order by bill_type, number)
   filter (where has_source_digest and has_live_version and not current_on_latest))[1:${DIGEST_EXAMPLE_LIMIT}::int]
  as source_digest_not_current_examples,
(array_agg(identifier order by bill_type, number)
   filter (where has_source_digest and not has_live_version))[1:${DIGEST_EXAMPLE_LIMIT}::int]
  as source_digest_deferred_examples,
```

The zod row schema gains `source_digest_deferred: countSchema` and `source_digest_deferred_examples:
identifierListSchema`. All other columns stay byte-for-byte the same, including
`eligible_with_current_digest`, `eligible_bills` and the resolution counts. That is AC2.

### Check logic (`indianaDigestCoverage`)

Rules are applied in this order:
1. `sourceDigestNotCurrent > 0` or `multipleCurrentDigests > 0` in any session → **fail**. This branch is
   unchanged; it now counts only bills that have a live version.
2. Otherwise, if the coverage ratio is low, or a non-vehicle bill has no source digest, **or
   `sourceDigestDeferred > 0`** → **warn**. The observation reads: summary; `"<s>: N with a digest upstream
   but no version yet (<listed>)"` for each session with deferred bills; the non-vehicle lists; then each
   applicable remedy (`DIGEST_UPSTREAM_REMEDY`, `DIGEST_DEFERRED_REMEDY`).
3. Otherwise → **pass**.

The fail branch does not mention deferred bills: the failure takes priority, and the deferred count still shows
in the rendered DIGESTS table. The expectation sentence becomes: "every bill with a digest upstream and a live
version has one current digest on its latest version; ≥ 85.000% …; only vehicle bills lack one upstream".

`describeDigestCoverage` (the summary sentence) does not change, so AC2's percentage text stays identical.

## 4. Data flow

1. Ingest is unchanged. A bundle without versions → `deferred` → `digestsUnattached += 1`, and nothing is written.
2. `qa` → `collectQaReport` → `readIndianaDigestCoverage`: the bill counts in `source_digest_deferred`, not in
   `source_digest_not_current`.
3. `evaluateQaChecks` → `indiana-digest-coverage` **warn** naming the bill; exit 0.
4. A later run (stream U, the weekly rescan, `--bill`, `--full`) sees a version → `inserted` → the next `qa`
   counts the bill in `eligibleWithCurrentDigest` and `sourceDigestDeferred` goes back to 0.
5. If a run wrote the version but the digest is still not current (a real defect), the bill now counts in
   `sourceDigestNotCurrent` → **fail**, as it does today.

`--since` and incremental runs need nothing new. M2-11 §4.3 already covers how a rescraped bill reaches the loader.

## 5. Error taxonomy

| Situation | Handling |
|---|---|
| Source digest, no live version | Typed outcome `deferred` (unchanged). QA count `sourceDigestDeferred`, check **warn**. |
| Source digest, live version, no current lsa row on the latest one (loader defect, `ceded`, ambiguous) | QA `sourceDigestNotCurrent`, check **fail** (unchanged). |
| Ambiguous digest on a bill with no version | Counts as deferred (warn) until a version lands, then as not current (fail). Accepted: the ambiguity is still caught once there is something to attach to. |
| SQL row fails the zod schema | Existing `selectRows` parse error; `qa` exits 1. |

No new error class and no new code: every case is a typed count or an existing failure path.

## 6. Idempotency, rate limits, and retries

QA is read-only, and running it twice gives the same report. Nothing here sends a request or writes a row, so
quotas are unaffected. The loader's re-run no-op property is untouched.

## 7. Configuration

None: no env vars, flags or thresholds. `DIGEST_EXAMPLE_LIMIT` (25) also applies to the new list.

## 8. Test plan

| AC | Test | Kind | File / fixture |
|---|---|---|---|
| AC1 (deferred is not a failure; counted and named) | `digestCoverage({ sourceDigestDeferred: 2, examples: { …, sourceDigestDeferred: ['HB 1999', 'SB 9'] } })` → status `warn`; observed contains `2 with a digest upstream but no version yet (HB 1999, SB 9)` and the deferred remedy. Combined with `sourceDigestNotCurrent: 1` → `fail`, and the observed sentence does not mention the deferred bills. Combined with a low ratio → one `warn` listing both. | unit | `qa/evaluate-qa-checks.test.ts` |
| AC1 (render) | The DIGESTS table has a `deferred` column with the number; example line `2026 deferred (no version yet): HB 1999, SB 9` | unit | `qa/render-qa-report.test.ts` |
| AC1 + AC3 (end to end, digest before version) | **Run 1**: a fake Open States serves recorded `SB 2` with `versions: []` (trimmed from the recorded DTO, not fabricated) → report `digestsUnattached 1`, no `lsa` row; `collectQaReport` → `sourceDigestDeferred 1`, `examples.sourceDigestDeferred ['SB 2']`, `sourceDigestNotCurrent 0`; the check is not `fail`. **Run 2**: recorded `SB 2` unchanged (with its versions) → `digestsInserted 1`; QA → `sourceDigestDeferred 0`, `eligibleWithCurrentDigest` one higher, `sourceDigestNotCurrent 0`. | integration (harness: `runHarnessedIngest` + `createFakeOpenStates`) | new `qa/indiana-digest-deferred.integration.test.ts`; fixture: existing `recordedBills('updated-since')` SB 2, so no new recording |
| AC1 (still fails with a live version) | Same world after run 2: set the SB 2 `lsa` row's `is_current = false` → `sourceDigestNotCurrent 1`, `sourceDigestDeferred 0`, check `fail` | integration | same file |
| AC2 (coverage unchanged for bills with a live version) | Load SB 2 (with versions) and SB 40 → capture `eligibleBills`, `eligibleWithCurrentDigest`, `resolutions*`. Then load HB 1065 with `versions: []` → the first set of numbers is unchanged except that `eligibleBills` grows by 1 (the deferred bill), and `sourceDigestDeferred` is 1. Unit: `describeDigestCoverage` text for `digestCoverage()` is byte-identical with and without `sourceDigestDeferred: 3`. | integration + unit | `qa/indiana-digest-coverage.adversarial.integration.test.ts` (one added case), `evaluate-qa-checks.test.ts` |
| Regression | The existing `collect-qa-report.integration.test.ts`, `qa-sections.acceptance.integration.test.ts` and adversarial cases pass with `sourceDigestDeferred: 0` added to their expected objects | integration | existing |

No new recorded fixtures. Every bill used is already recorded under `indiana/client/fixtures/`.

## 9. Alternatives considered

- **(b) A post-pass inside the run.** There is nothing to pass over: the version set is written before the
  reconciler runs, in the same transaction (fact 1), so a deferred bill has no version anywhere in the run.
  This would be zero lines of value.
- **Leave deferred bills out of the coverage denominator.** This would move the percentage whenever
  `deferred > 0` and change what `eligibleBills` means. Keeping the ratio as it is meets AC2 literally, and a
  low ratio only warns anyway.
- **Split `digestsUnattached` into `digestsDeferred` in the run counts.** Not needed for any AC, and it would
  change the `ingest_runs.counts` shape that M2-10's box alerts may read. QA already names the bills.
- **Fail deferred bills after N days.** Speculative until the 2027 session shows how long the window lasts.
  See open question 1.

## 10. Open questions for Dakota

1. **Should a bill that stays deferred for a long time eventually fail?** **Recommendation: no, not now.** Warn
   only. Revisit after two weeks of the 2027 session if any bill sits in the deferred list past a weekly rescan.
   Adding it would need a per-bill "first seen deferred" timestamp, which the schema does not have.
2. **How long the deferral window lasts upstream (digest present, version not yet listed) is unverified.** The
   2026 data has no such bill, and checking it live would cost budgeted requests. **Recommendation: accept this;
   the daily `qa` warn line on the box is the measurement.**

## Operator expectation after merge

- **Dev (`justus`)**: `just qa` → `indiana-digest-coverage` **pass**, same observed sentence as today ("697 of
  759 … 91.831% …"), DIGESTS table `deferred 0`. Run no ingest just to see the change.
- **Production (`justus_production`, run by the orchestrator, not the designer)**: expected to be identical
  (pass, 697/759, deferred 0), since M2-11's backfill gave both databases the same numbers on 2026-12-11. If
  `deferred > 0` appears there, the check reads **warn** (exit 0) and lists the bills. No backfill or migration
  is needed.
- **During the 2027 session**: an occasional warn listing newly introduced bills is expected and clears itself
  on the next run that sees their versions. A **fail** on `sourceDigestNotCurrent` still means a loader problem
  (follow `DIGEST_LOADER_REMEDY`).
