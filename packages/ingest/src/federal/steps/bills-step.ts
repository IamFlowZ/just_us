/**
 * The bills step (`federal:bills:{c}`):
 *   A. discovery: every tracked member's sponsored/cosponsored lists → partial rows + tracked-state
 *      sponsorships (cosponsor dates from `/cosponsors`, fetched for new cosponsorships only);
 *   B. feed: `/bill/{c}?fromDateTime=since&toDateTime=runStart` ∩ tracked bills;
 *   C. refresh: re-hydrate updated hydrated bills (and those with a new tracked pair), unbudgeted;
 *   D. hydrate: up to `--hydrate` bills from the queue;
 *      C and D hydrate `deps.hydrationConcurrency` bills at a time (M1-13 U2; C finishes before D);
 *   E. counts and the watermark.
 */

import type { Logger } from '@just-us/shared';
import { NoTrackedMembersError } from '../../common/errors.js';
import type { ItemResult } from '../../common/item-results.js';
import { TRACKED_STATE_CODE } from '../../common/tracked-state.js';
import { resolveSince } from '../../common/watermark.js';
import { type BillKey, billKeyFromParts, billSourceId } from '../bill-types.js';
import { congressForDate } from '../calendar.js';
import { compareCodeUnits } from '../compare.js';
import { MEMBER_LEGISLATION_RELATIONS } from '../congress-gov/congress-gov-urls.js';
import { utcMidnight } from '../eastern-time.js';
import { billsScope, FEDERAL_SOURCE, type FederalIngestOptions } from '../federal-options.js';
import {
  type CosponsorDetail,
  type DiscoveredBill,
  groupDiscoveredBills,
  type MemberLegislationList,
  mapPartialBill,
  trackedCosponsorDetails,
} from '../mappers/member-legislation-mapper.js';
import { hydratedPairKey, type StoredBill } from '../store/federal-reader.js';
import { forEachConcurrently } from './for-each-concurrently.js';
import { hydrateBill } from './hydrate-bill.js';
import { isBillRefreshDue, mergeHydrationQueue } from './hydration-queue.js';
import {
  type FederalDependencies,
  loadedOutcome,
  processItem,
  runStep,
  type StepExecution,
  type StepReport,
} from './step-runner.js';

/**
 * Production hydration concurrency. Four workers keep about four requests in flight, which keeps a
 * full hydration rate-bound (not latency-bound) up to ≈ 0.9 s per request at --rate 15000 (M1-13
 * design §4.4). Hydrations write disjoint rows (one bill and its children each), so the order in
 * which they finish changes no result.
 */
export const BILL_HYDRATION_CONCURRENCY = 4;

/**
 * Throws a RangeError when a phase would hydrate one bill twice: a programmer error (two concurrent
 * writers on one row). Exported for its unit test.
 */
export function assertUniqueKeys(phase: string, sourceIds: readonly string[]): void {
  const unique = new Set(sourceIds);
  if (unique.size !== sourceIds.length) {
    const duplicates = sourceIds.filter((sourceId, index) => sourceIds.indexOf(sourceId) !== index);
    throw new RangeError(
      `bills step ${phase}: a bill appears more than once (${[...new Set(duplicates)].join(', ')})`,
    );
  }
}

/**
 * Logged once per rejection that settled after the step had already failed: the pool rethrows only the
 * first (which ends the step), so each later one is recorded here with its bill.
 */
export const DROPPED_CONCURRENT_REJECTION_LOG_MESSAGE =
  'bill call failed after the step had already failed; the first failure ends the step';

/** Logs a later concurrent rejection at error level with its bill key (never swallowed). */
function logDroppedRejection(
  logger: Logger,
  phase: string,
  sourceId: string,
  error: unknown,
): void {
  logger.error({ phase, key: sourceId, err: error }, DROPPED_CONCURRENT_REJECTION_LOG_MESSAGE);
}

interface RefreshRequest {
  readonly key: BillKey;
  readonly force: boolean;
  /** Where a failed refresh holds the watermark: the feed item's updateDate (null when only discovery asked). */
  readonly hold: Date | null;
}

/**
 * Cosponsor details for a discovered bill: the stored ones when every tracked cosponsor is already
 * dated on the partial row, else one `/cosponsors` fetch (all pages) for the bill (Dakota, gate 1:
 * fetch cosponsors at discovery).
 */
async function cosponsorDetailsFor(
  deps: FederalDependencies,
  bill: DiscoveredBill,
  stored: StoredBill | undefined,
): Promise<ReadonlyMap<string, CosponsorDetail>> {
  const cosponsorIds = bill.pairs
    .filter((pair) => pair.role === 'cosponsor')
    .map((pair) => pair.member.bioguideId);
  if (cosponsorIds.length === 0) {
    return new Map();
  }
  const storedDetails = new Map(
    (stored?.partial?.sponsorships ?? []).flatMap(
      (sponsorship): readonly (readonly [string, CosponsorDetail])[] => {
        const bioguideId = sponsorship.sourceKey.split(':')[1];
        return sponsorship.role === 'cosponsor' &&
          bioguideId !== undefined &&
          sponsorship.sponsoredOn !== null &&
          sponsorship.isOriginalCosponsor !== null
          ? [
              [
                bioguideId,
                {
                  sponsoredOn: sponsorship.sponsoredOn,
                  withdrawnOn: sponsorship.withdrawnOn,
                  isOriginalCosponsor: sponsorship.isOriginalCosponsor,
                },
              ],
            ]
          : [];
      },
    ),
  );
  if (cosponsorIds.every((bioguideId) => storedDetails.has(bioguideId))) {
    return storedDetails;
  }
  const cosponsors = await deps.congressGov.listBillCosponsors(bill.key);
  return trackedCosponsorDetails(cosponsors.items, TRACKED_STATE_CODE);
}

async function executeBillsStep(
  deps: FederalDependencies,
  options: FederalIngestOptions,
  since: Date | undefined,
): Promise<StepExecution> {
  const runStart = new Date(deps.clock.now());
  const { congress } = options;
  const results: ItemResult[] = [];
  const seen: Date[] = [];
  const examined = new Set<string>();
  const record = (result: ItemResult): void => {
    results.push(result);
    if (result.kind === 'loaded' && result.seenUpdate !== null && since !== undefined) {
      seen.push(result.seenUpdate);
    }
  };
  try {
    const sessionId = await deps.writer.ensureCongressSession(congress);
    const legislatorIds = await deps.reader.legislatorIdsByBioguide();
    let stored = await deps.reader.storedBills(sessionId);
    const pairs = await deps.reader.hydratedIndianaPairs(sessionId);
    const tracked = await deps.reader.trackedMembers(congress);
    const refresh = new Map<string, RefreshRequest>();

    // A. Discovery. Any list failure fails the step: partial sponsorship sets come from these lists.
    if (tracked.length === 0) {
      if (congress === congressForDate(runStart)) {
        throw new NoTrackedMembersError(congress);
      }
      deps.logger.info({ congress }, 'no tracked members for a past congress; skipping discovery');
    } else {
      const lists: MemberLegislationList[] = [];
      for (const member of tracked) {
        for (const relation of MEMBER_LEGISLATION_RELATIONS) {
          const list = await deps.congressGov.listMemberLegislation(member.bioguideId, relation);
          lists.push({ member, relation, items: list.items });
        }
      }
      const discovery = groupDiscoveredBills(lists, congress);
      for (const skipped of discovery.skipped) {
        results.push({
          kind: 'skipped',
          key: `${skipped.bioguideId}:${skipped.detail}`,
          reason: skipped.reason,
        });
        if (skipped.reason === 'unknown-legislation') {
          deps.logger.warn(
            { bioguideId: skipped.bioguideId, detail: skipped.detail },
            'unclassifiable legislation listing skipped',
          );
        }
      }
      for (const bill of discovery.bills) {
        const sourceId = billSourceId(bill.key);
        examined.add(sourceId);
        const storedBill = stored.get(sourceId);
        if (storedBill !== undefined && storedBill.detailFetchedAt !== null) {
          // Hydration owns this row. A new tracked pair means the §4.4 short-circuit must be bypassed.
          const missingPair = bill.pairs.some(
            (pair) => !pairs.has(hydratedPairKey(sourceId, pair.role, pair.member.bioguideId)),
          );
          if (missingPair) {
            refresh.set(sourceId, { key: bill.key, force: true, hold: null });
          } else {
            // Listed only, not fetched: never a retry of a held bill (M1-12 §12).
            results.push({
              ...loadedOutcome(
                { outcome: 'unchanged', removed: 0, restored: 0 },
                { fetched: false },
              ),
              key: sourceId,
            });
          }
          continue;
        }
        results.push(
          await processItem({
            key: sourceId,
            previous: results,
            holdWatermarkAt: null,
            logger: deps.logger,
            lockLost: deps.lockLost,
            run: async () => {
              const cosponsorDetails = await cosponsorDetailsFor(deps, bill, storedBill);
              const loaded = await deps.writer.loadPartialBill(
                mapPartialBill(bill, { sessionId, cosponsorDetails }),
                storedBill,
              );
              return loadedOutcome(loaded);
            },
          }),
        );
      }
      stored = await deps.reader.storedBills(sessionId);
    }

    // B. The update feed ∩ tracked bills (an initial run has nothing hydrated to refresh).
    const feedUpdatedPartials: BillKey[] = [];
    if (since !== undefined) {
      const feed = await deps.congressGov.listUpdatedBills(congress, { from: since, to: runStart });
      for (const item of feed.items) {
        const key = billKeyFromParts(item.congress, item.type, item.number);
        if (key === undefined || key.congress !== congress) {
          deps.logger.debug(
            { type: item.type, number: item.number },
            'feed item is not a bill of this congress',
          );
          continue;
        }
        seen.push(utcMidnight(item.updateDateIncludingText));
        const sourceId = billSourceId(key);
        const storedBill = stored.get(sourceId);
        if (storedBill === undefined) {
          continue;
        }
        examined.add(sourceId);
        if (storedBill.detailFetchedAt === null) {
          if (!feedUpdatedPartials.some((partial) => billSourceId(partial) === sourceId)) {
            feedUpdatedPartials.push(key);
          }
        } else if (
          isBillRefreshDue({
            listedUpdateDate: item.updateDateIncludingText,
            detailFetchedAt: storedBill.detailFetchedAt,
          })
        ) {
          refresh.set(sourceId, {
            key,
            force: refresh.get(sourceId)?.force ?? false,
            // The feed selects on updateDate, never on updateDateIncludingText (which is later
            // whenever text followed the last action). Holding at the later date could start the
            // next window after the only date the feed lists this bill under.
            hold: utcMidnight(item.updateDate),
          });
        }
      }
    }

    const concurrency = deps.hydrationConcurrency ?? 1;
    // C. Refresh: bills known to have changed are not budgeted.
    const refreshedKeys = [...refresh.keys()].toSorted(compareCodeUnits);
    assertUniqueKeys('refresh', refreshedKeys);
    await forEachConcurrently(
      refreshedKeys,
      concurrency,
      async (sourceId) => {
        const request = refresh.get(sourceId);
        if (request === undefined) {
          return;
        }
        examined.add(sourceId);
        record(
          await processItem({
            key: sourceId,
            previous: results,
            holdWatermarkAt: request.hold,
            logger: deps.logger,
            lockLost: deps.lockLost,
            run: () =>
              hydrateBill(deps, {
                key: request.key,
                stored: stored.get(sourceId),
                force: request.force,
                tag: 'refreshed',
                sessionId,
                legislatorIds,
              }),
          }),
        );
      },
      (error, sourceId) => logDroppedRejection(deps.logger, 'refresh', sourceId, error),
    );

    // D. Hydration, budgeted.
    if (options.hydrationBudget > 0) {
      const alreadyRefreshed = new Set(refreshedKeys);
      const candidates = await deps.reader.hydrationCandidates({
        sessionId,
        now: runStart,
        limit: options.hydrationBudget + feedUpdatedPartials.length + alreadyRefreshed.size,
      });
      const queue = mergeHydrationQueue({
        feedUpdatedPartials: feedUpdatedPartials.filter(
          (key) => !alreadyRefreshed.has(billSourceId(key)),
        ),
        candidates: candidates.filter(
          (candidate) => !alreadyRefreshed.has(billSourceId(candidate.key)),
        ),
        budget: options.hydrationBudget,
      });
      assertUniqueKeys(
        'hydration',
        queue.map((candidate) => billSourceId(candidate.key)),
      );
      await forEachConcurrently(
        queue,
        concurrency,
        async (candidate) => {
          const sourceId = billSourceId(candidate.key);
          examined.add(sourceId);
          const storedBill = stored.get(sourceId);
          record(
            await processItem({
              key: sourceId,
              previous: results,
              holdWatermarkAt: null,
              logger: deps.logger,
              lockLost: deps.lockLost,
              run: () =>
                hydrateBill(deps, {
                  key: candidate.key,
                  stored: storedBill,
                  force: false,
                  tag:
                    storedBill === undefined || storedBill.detailFetchedAt === null
                      ? 'hydrated'
                      : 'refreshed',
                  sessionId,
                  legislatorIds,
                }),
            }),
          );
        },
        (error, candidate) =>
          logDroppedRejection(deps.logger, 'hydration', billSourceId(candidate.key), error),
      );
    }

    // E. An initial run's discovery is a complete snapshot as of runStart.
    if (since === undefined) {
      seen.push(runStart);
    }
    return { results, fetched: examined.size, seen };
  } catch (error) {
    return { results, fetched: examined.size, seen, stepError: error };
  }
}

/** Runs the bills step. */
export async function runBillsStep(
  deps: FederalDependencies,
  options: FederalIngestOptions,
): Promise<StepReport> {
  const scope = billsScope(options.congress);
  const previousWatermark = await deps.runs.lastSuccessfulWatermark(FEDERAL_SOURCE, scope);
  const since = resolveSince({
    explicitSince: options.explicitSince,
    lastSuccessfulWatermark: previousWatermark,
  });
  return runStep(
    {
      runs: deps.runs,
      logger: deps.logger,
      clock: deps.clock,
      quota: deps.congressGov.rateLimitStatus,
      lockLost: deps.lockLost,
    },
    { scope, since, previousWatermark, execute: () => executeBillsStep(deps, options, since) },
  );
}
