/**
 * The QA checks of M1-08 §1.6, M2-11 §7.1 and later cards (M2-14: indiana-voter-chamber-mismatch; M2-17: indiana-open-first-term-seating), evaluated over a collected report. Pure: the same report and
 * thresholds always give the same checks, in `QA_CHECK_IDS` order.
 */
import { CHAMBERS, type Chamber } from '@just-us/db';
import { describeExpiredHoldRemedy } from './expired-hold-remedy.js';
import { formatRatioAsPercent } from './format-ratio-as-percent.js';
import { parseIngestScope } from './parse-ingest-scope.js';
import {
  QA_CHECK_IDS,
  type QaCheck,
  type QaCheckId,
  type QaCheckStatus,
  type QaDigestCoverage,
  type QaPendingFederalBill,
  type QaReport,
  type QaUnresolvedRate,
  type QaVoteGroup,
} from './qa-report.js';
import { QA_THRESHOLDS, type QaThresholds } from './qa-thresholds.js';

/** The report without its checks: what the evaluator reads. */
export type QaReportSections = Omit<QaReport, 'checks'>;

/** How many items an `observed` sentence names before '… and N more'. */
const LISTED_IN_OBSERVATION = 5;
const NUMBER_FORMAT = new Intl.NumberFormat('en-US');
/** Three decimals for the bar; observed rates go through formatRatioAsPercent (rounded up when failing). */
const PERCENT_DIGITS = 3;

function count(value: number): string {
  return NUMBER_FORMAT.format(value);
}

function percent(ratio: number): string {
  return `${(ratio * 100).toFixed(PERCENT_DIGITS)}%`;
}

/** 'a', 'a and b', 'a, b and c'. */
function listedWithAnd(items: readonly string[]): string {
  const last = items.at(-1) ?? '';
  return items.length <= 1 ? last : `${items.slice(0, -1).join(', ')} and ${last}`;
}

/** 'a, b, c' or 'a, b, c, d, e … and 3 more'. */
function listed(items: readonly string[]): string {
  const shown = items.slice(0, LISTED_IN_OBSERVATION).join(', ');
  const rest = items.length - LISTED_IN_OBSERVATION;
  return rest > 0 ? `${shown} … and ${rest} more` : shown;
}

function check(
  id: QaCheckId,
  status: QaCheckStatus,
  observed: string,
  expectation: string,
): QaCheck {
  return { id, status, observed, expectation };
}

function isIndianaVoteGroup(group: QaVoteGroup): boolean {
  return group.source === 'openstates';
}

function rateOf(
  rates: readonly QaUnresolvedRate[],
  level: QaUnresolvedRate['level'],
  kind: QaUnresolvedRate['kind'],
): QaUnresolvedRate {
  return (
    rates.find((rate) => rate.level === level && rate.kind === kind) ?? {
      level,
      kind,
      unresolved: 0,
      total: 0,
    }
  );
}

function rateCheck(id: QaCheckId, rate: QaUnresolvedRate, maximum: number, noun: string): QaCheck {
  const ratio = rate.total === 0 ? 0 : rate.unresolved / rate.total;
  const passes = ratio <= maximum;
  // A failing rate rounds up, so it never prints at or below the bar it exceeds (0.5004% → 0.501%).
  const observedPercent = formatRatioAsPercent(
    rate.unresolved,
    rate.total,
    passes ? 'nearest' : 'up',
  );
  return check(
    id,
    passes ? 'pass' : 'fail',
    `${observedPercent} (${count(rate.unresolved)} of ${count(rate.total)} live ${noun})`,
    `≤ ${percent(maximum)}`,
  );
}

function groupLabel(group: QaVoteGroup): string {
  const session =
    group.congressSession === null ? group.session : `${group.session}-${group.congressSession}`;
  return `${group.source} ${group.chamber} ${session}`;
}

function latestRunsSucceeded(report: QaReportSections): QaCheck {
  const failed = report.runs.filter((run) => run.latest.status === 'failed');
  const running = report.runs.filter((run) => run.latest.status === 'running').length;
  return check(
    'latest-runs-succeeded',
    failed.length > 0 ? 'fail' : 'pass',
    failed.length > 0
      ? `${failed.length} of ${report.runs.length} scopes' latest runs failed: ${listed(failed.map((run) => `${run.scope} (${run.latest.error ?? 'no error recorded'})`))}`
      : `${report.runs.length} scopes; none failed${running > 0 ? `; ${running} running` : ''}`,
    'the latest run of every (source, scope) succeeded',
  );
}

function noStaleRunningRuns(report: QaReportSections, thresholds: QaThresholds): QaCheck {
  const stale = report.runs.filter((run) => run.staleRunning > 0);
  const hours = thresholds.staleRunningRunAgeMs / 3_600_000;
  return check(
    'no-stale-running-runs',
    stale.length > 0 ? 'warn' : 'pass',
    stale.length > 0
      ? `${stale.reduce((total, run) => total + run.staleRunning, 0)} running rows older than ${hours} h: ${listed(stale.map((run) => run.scope))}`
      : 'none',
    `no running row older than ${hours} h`,
  );
}

function describeKinds(kinds: Readonly<Record<string, number>>): string {
  const entries = Object.entries(kinds);
  return entries.length === 0 ? '' : ` (${entries.map(([kind, n]) => `${kind} ${n}`).join(', ')})`;
}

function failedItems(report: QaReportSections): QaCheck {
  const failing = report.runs.filter((run) => run.latest.counts.failed > 0);
  return check(
    'failed-items',
    failing.length > 0 ? 'warn' : 'pass',
    failing.length > 0
      ? listed(
          failing.map(
            (run) =>
              `${run.scope}: failed ${run.latest.counts.failed}${describeKinds(run.latest.counts.failedByKind)}`,
          ),
        )
      : 'no failed items in any latest run',
    'the latest run of every scope has failed = 0',
  );
}

/** '2026-09-20' from an ISO instant: the hold date an operator reruns from. */
function dateOf(instant: string): string {
  return instant.slice(0, 10);
}

function expiredWatermarkHolds(report: QaReportSections): QaCheck {
  // M1-12: the record of every expiry no later succeeded run re-covered, not the latest run alone.
  const onRecord = report.runs.filter((run) => run.unresolvedExpiredHolds.count > 0);
  const generatedAt = new Date(report.generatedAt);
  // M1-13 AC5a: each scope carries its own remedy (a full pass or a retry of the item clears a hold).
  return check(
    'expired-watermark-holds',
    onRecord.length > 0 ? 'warn' : 'pass',
    onRecord.length > 0
      ? listed(
          onRecord.map(({ scope, unresolvedExpiredHolds: { count, oldestAt } }) => {
            const held = oldestAt === null ? `${count}` : `${count} since ${dateOf(oldestAt)}`;
            const remedy = describeExpiredHoldRemedy(
              parseIngestScope(scope),
              generatedAt,
              oldestAt,
            );
            return `${scope}: ${held} — ${remedy}`;
          }),
        )
      : 'none',
    'no expired watermark hold is still on record',
  );
}

/** What to do when a stored digest is missing or doubled: the loader is the suspect. */
const DIGEST_LOADER_REMEDY =
  're-run `just ingest indiana --session <s> --bill <ids>` (or `--full`); if it persists, the digest loader is wrong: open a defect';
/** What to do when coverage is low: upstream is usually just behind. */
const DIGEST_UPSTREAM_REMEDY =
  "upstream has no digest yet (new introductions take a day or two); the bill page shows 'no official summary yet'; re-check after the next run";
/** What to do about a deferred digest (M2-13): nothing unless it persists. */
const DIGEST_DEFERRED_REMEDY =
  'upstream has a digest but no bill version yet; the next run that sees a version attaches it; if a bill stays listed after the weekly rescan, check its versions upstream';

function describeDigestCoverage(coverage: QaDigestCoverage): string {
  const ratio =
    coverage.eligibleBills === 0 ? 1 : coverage.eligibleWithCurrentDigest / coverage.eligibleBills;
  const others = coverage.eligibleWithoutSourceDigest - coverage.vehicleBillsWithoutSourceDigest;
  return `${coverage.session}: ${count(coverage.eligibleWithCurrentDigest)} of ${count(coverage.eligibleBills)} bills and joint resolutions have a current digest (${percent(ratio)}); ${count(coverage.eligibleWithoutSourceDigest)} without one upstream (${count(coverage.vehicleBillsWithoutSourceDigest)} vehicle bills, ${count(others)} others); resolutions ${count(coverage.resolutionsWithCurrentDigest)} of ${count(coverage.resolutions)}`;
}

function indianaDigestCoverage(report: QaReportSections, thresholds: QaThresholds): QaCheck {
  const expectation = `every bill with a digest upstream and a live version has one current digest on its latest version; ≥ ${percent(thresholds.indianaDigestCoverageMin)} of bills and joint resolutions have one; only vehicle bills lack one upstream`;
  if (report.digests.length === 0) {
    return check('indiana-digest-coverage', 'pass', 'no Indiana bills', expectation);
  }
  const summary = report.digests.map(describeDigestCoverage).join('; ');
  const broken = report.digests.filter(
    (coverage) => coverage.sourceDigestNotCurrent > 0 || coverage.multipleCurrentDigests > 0,
  );
  if (broken.length > 0) {
    const problems = broken.flatMap((coverage) => [
      ...(coverage.sourceDigestNotCurrent > 0
        ? [
            `${coverage.session}: ${count(coverage.sourceDigestNotCurrent)} with a digest upstream but none current (${listed(coverage.examples.sourceDigestNotCurrent)})`,
          ]
        : []),
      ...(coverage.multipleCurrentDigests > 0
        ? [
            `${coverage.session}: ${count(coverage.multipleCurrentDigests)} with several current digests (${listed(coverage.examples.multipleCurrentDigests)})`,
          ]
        : []),
    ]);
    return check(
      'indiana-digest-coverage',
      'fail',
      `${problems.join('; ')}; ${DIGEST_LOADER_REMEDY}. ${summary}`,
      expectation,
    );
  }
  const low = report.digests.filter(
    (coverage) =>
      coverage.eligibleBills > 0 &&
      coverage.eligibleWithCurrentDigest / coverage.eligibleBills <
        thresholds.indianaDigestCoverageMin,
  );
  const nonVehicle = report.digests.filter(
    (coverage) => coverage.examples.nonVehicleWithoutSourceDigest.length > 0,
  );
  // M2-13: a digest with no version to attach to is upstream timing, not a loader defect.
  const deferred = report.digests.filter((coverage) => coverage.sourceDigestDeferred > 0);
  if (low.length > 0 || nonVehicle.length > 0 || deferred.length > 0) {
    const listedDeferred = deferred.map(
      (coverage) =>
        `${coverage.session}: ${count(coverage.sourceDigestDeferred)} with a digest upstream but no version yet (${listed(coverage.examples.sourceDigestDeferred)})`,
    );
    const listedNonVehicle = nonVehicle.map(
      (coverage) =>
        `${coverage.session} without a digest upstream: ${listed(coverage.examples.nonVehicleWithoutSourceDigest)}`,
    );
    const remedies = [
      ...(low.length > 0 || nonVehicle.length > 0 ? [DIGEST_UPSTREAM_REMEDY] : []),
      ...(deferred.length > 0 ? [DIGEST_DEFERRED_REMEDY] : []),
    ];
    return check(
      'indiana-digest-coverage',
      'warn',
      [summary, ...listedDeferred, ...listedNonVehicle, ...remedies].join('; '),
      expectation,
    );
  }
  return check('indiana-digest-coverage', 'pass', summary, expectation);
}

function summariesOfficialOnly(report: QaReportSections): QaCheck {
  const { generatedRows, byGenerator } = report.summaryProvenance;
  const entries = Object.entries(byGenerator);
  const total = entries.reduce((sum, [, rows]) => sum + rows, 0);
  const breakdown =
    entries.length === 0
      ? ''
      : ` (${entries.map(([generator, rows]) => `${generator} ${count(rows)}`).join(', ')})`;
  return check(
    'summaries-official-only',
    generatedRows > 0 ? 'fail' : 'pass',
    generatedRows > 0
      ? `${count(generatedRows)} of ${count(total)} summaries are not official text${breakdown}; find the writer; generated summaries need their own card`
      : `${count(total)} summaries, all official text${breakdown}`,
    'every summary is official text (CRS or LSA); no generated text at launch (CLAUDE.md)',
  );
}

function expectedSeats(thresholds: QaThresholds, chamber: Chamber): number {
  return chamber === 'house' ? thresholds.indianaSeats.house : thresholds.indianaSeats.senate;
}

function indianaRoster(report: QaReportSections, thresholds: QaThresholds): QaCheck {
  const chambers = CHAMBERS.map((chamber) => {
    const seats = report.roster.indiana.find((entry) => entry.chamber === chamber);
    return {
      chamber,
      expected: expectedSeats(thresholds, chamber),
      seats: seats?.seats ?? 0,
      filled: seats?.filled ?? 0,
      vacant: seats?.vacantDistricts ?? [],
      overfull: seats?.overfullDistricts ?? [],
    };
  });
  const overfull = chambers.flatMap((chamber) => chamber.overfull);
  const vacant = chambers.flatMap((chamber) => chamber.vacant);
  const missingSeats = chambers.filter((chamber) => chamber.seats !== chamber.expected);
  const status: QaCheckStatus =
    overfull.length > 0 || missingSeats.length > 0 ? 'fail' : vacant.length > 0 ? 'warn' : 'pass';
  const parts = [
    chambers
      .map((chamber) => `${chamber.chamber} ${chamber.filled}/${chamber.seats} filled`)
      .join(', '),
    ...(overfull.length > 0 ? [`overfull: ${listed(overfull)}`] : []),
    ...(vacant.length > 0 ? [`vacant: ${listed(vacant)}`] : []),
    ...(missingSeats.length > 0
      ? [
          `district rows: ${missingSeats.map((chamber) => `${chamber.chamber} ${chamber.seats} ≠ ${chamber.expected}`).join(', ')}`,
        ]
      : []),
  ];
  return check(
    'indiana-roster',
    status,
    `${parts.join('; ')} (on ${report.roster.indianaDate})`,
    `${thresholds.indianaSeats.house} House + ${thresholds.indianaSeats.senate} Senate districts, each with exactly one current holder (two fail, a vacancy warns)`,
  );
}

function indianaVotesHavePositions(report: QaReportSections): QaCheck {
  const groups = report.votes.filter(isIndianaVoteGroup);
  const votes = groups.reduce((total, group) => total + group.votes, 0);
  const without = groups.reduce((total, group) => total + group.votesWithoutPositions, 0);
  const mismatches = groups.reduce((total, group) => total + group.positionCountMismatches, 0);
  const examples = groups.flatMap((group) => [
    ...group.examples.withoutPositions,
    ...group.examples.positionCountMismatches,
  ]);
  return check(
    'indiana-votes-have-positions',
    without > 0 ? 'fail' : mismatches > 0 ? 'warn' : 'pass',
    `${count(votes)} live votes; ${count(without)} without positions; ${count(mismatches)} count mismatches${examples.length > 0 ? ` (e.g. ${listed(examples)})` : ''}`,
    'every live Indiana vote has ≥ 1 live position (fail); positions = yes + no + present + not voting (warn)',
  );
}

function indianaVoterNameConcentration(
  report: QaReportSections,
  thresholds: QaThresholds,
): QaCheck {
  const concentrated = report.unresolved.voters.filter(
    (name) =>
      name.source === 'openstates' && name.parents > thresholds.indianaUnresolvedNameVotesMax,
  );
  const worst = report.unresolved.voters.find((name) => name.source === 'openstates');
  return check(
    'indiana-voter-name-concentration',
    concentrated.length > 0 ? 'fail' : 'pass',
    concentrated.length > 0
      ? listed(
          concentrated.map(
            (name) =>
              `'${name.name}' (${name.session} ${name.chamber ?? '?'}) on ${name.parents} votes`,
          ),
        )
      : worst === undefined
        ? 'no unresolved Indiana voter'
        : `the most frequent is '${worst.name}' on ${worst.parents} votes`,
    `no unresolved (session, chamber, printed name) on more than ${thresholds.indianaUnresolvedNameVotesMax} live votes`,
  );
}

/**
 * M2-14: live Indiana positions credited to a legislator not seated in the vote's chamber that day.
 * Fail on any legislator with terms elsewhere; warn on one with no terms at all (seat unknown).
 */
function indianaVoterChamberMismatch(report: QaReportSections): QaCheck {
  const mismatches = report.voterChamberMismatches;
  const status: QaCheckStatus = mismatches.some((mismatch) => mismatch.kind === 'not-seated')
    ? 'fail'
    : mismatches.length > 0
      ? 'warn'
      : 'pass';
  return check(
    'indiana-voter-chamber-mismatch',
    status,
    mismatches.length === 0
      ? "every live Indiana position is credited to a member seated in the vote's chamber that day"
      : listed(
          mismatches.map(
            (mismatch) =>
              `${mismatch.session} ${mismatch.chamber} '${mismatch.voterName}' → ${mismatch.legislatorSlug}${mismatch.kind === 'no-terms' ? ' (no terms)' : ''}: ${count(mismatch.positions)} positions on ${count(mismatch.votes)} votes`,
          ),
        ),
    "no live Indiana position credited to a legislator without a live term in the vote's chamber on the vote date (fail); none credited to a legislator with no terms at all (warn)",
  );
}

/**
 * M2-17: live Indiana positions seated only through the open-first-term allowance (warn), with the
 * split of live open Indiana terms by start source. M2-21: only a derived earliest start qualifies.
 */
function indianaOpenFirstTermSeating(report: QaReportSections): QaCheck {
  // Distinct totals from SQL: groups share roll calls, so their vote counts cannot be summed.
  const totals = report.openFirstTermSeatingTotals;
  const starts = report.indianaOpenTermStarts;
  const counted = (value: number, singular: string, plural: string): string =>
    `${count(value)} ${value === 1 ? singular : plural}`;
  return check(
    'indiana-open-first-term-seating',
    report.openFirstTermSeatings.length > 0 || totals.positions > 0 ? 'warn' : 'pass',
    `${counted(totals.positions, 'position', 'positions')} on ${counted(totals.votes, 'vote', 'votes')} (${counted(totals.legislators, 'legislator', 'legislators')}) seated only through the open-first-term allowance; open Indiana terms: ${count(starts.published)} published starts, ${count(starts.derived)} derived`,
    "no live Indiana position is seated only because its legislator's earliest term, whose start is derived, counts as open backwards",
  );
}

function presidingOfficer(report: QaReportSections, thresholds: QaThresholds): QaCheck {
  const crowded = report.presidingOfficer.filter(
    (group) => group.legislators.length > thresholds.presidingOfficerLegislatorsMax,
  );
  const unresolved = report.presidingOfficer.filter((group) => group.unresolved > 0);
  return check(
    'presiding-officer',
    crowded.length > 0 || unresolved.length > 0 ? 'warn' : 'pass',
    report.presidingOfficer.length === 0
      ? 'no Speaker position stored'
      : listed(
          report.presidingOfficer.map(
            (group) =>
              `${group.session} ${group.chamber}: ${group.legislators.map((legislator) => `${legislator.name} ×${legislator.votes}`).join(', ') || 'nobody'}; ${group.unresolved} unresolved`,
          ),
        ),
    `≤ ${thresholds.presidingOfficerLegislatorsMax} legislator credited as "Mr./Madam Speaker" per session and chamber, and no unresolved Speaker position`,
  );
}

function indianaVotesMoved(report: QaReportSections): QaCheck {
  const moved = report.runs.filter(
    (run) => parseIngestScope(run.scope).kind === 'indiana-bills' && run.votesMovedTotal > 0,
  );
  const total = moved.reduce((sum, run) => sum + run.votesMovedTotal, 0);
  return check(
    'indiana-votes-moved',
    total > 0 ? 'warn' : 'pass',
    total > 0
      ? `${total} moves: ${listed(moved.map((run) => `${run.scope} ${run.votesMovedTotal}`))} (see the 'Vote moved between bills' log lines)`
      : 'none',
    'Σ votesMoved over all Indiana runs = 0',
  );
}

function votesWithoutBills(report: QaReportSections): QaCheck {
  const indiana = report.votes.filter(isIndianaVoteGroup);
  const indianaWithout = indiana.reduce((total, group) => total + group.withoutBill, 0);
  const federal = report.votes
    .filter((group) => !isIndianaVoteGroup(group) && group.withoutBill > 0)
    .map(
      (group) =>
        `${groupLabel(group)}: ${Object.entries(group.withoutBillByMotionKind)
          .map(([kind, n]) => `${kind} ${n}`)
          .join(', ')}`,
    );
  return check(
    'votes-without-bills',
    indianaWithout > 0 ? 'fail' : 'pass',
    `Indiana ${count(indianaWithout)}; federal: ${federal.length === 0 ? 'none' : federal.join('; ')}`,
    '0 live Indiana votes without a bill (fail); federal votes without a bill counted by motion kind',
  );
}

function federalDelegation(report: QaReportSections, thresholds: QaThresholds): QaCheck {
  const { members, congress } = report.roster.federal;
  const house = members.filter((member) => member.chamber === 'house').length;
  const senate = members.filter((member) => member.chamber === 'senate').length;
  const over = house > thresholds.federalSeats.house || senate > thresholds.federalSeats.senate;
  const under = house < thresholds.federalSeats.house || senate < thresholds.federalSeats.senate;
  return check(
    'federal-delegation',
    over ? 'fail' : under ? 'warn' : 'pass',
    `House ${house}, Senate ${senate} (congress ${congress})`,
    `${thresholds.federalSeats.house} House + ${thresholds.federalSeats.senate} Senate members with a live congress:${congress} term (more fail, fewer warn)`,
  );
}

function federalPeopleResolved(report: QaReportSections): QaCheck {
  const positions = rateOf(report.unresolved.rates, 'federal', 'positions');
  const sponsorships = rateOf(report.unresolved.rates, 'federal', 'sponsorships');
  const names = report.unresolved.voters
    .filter((name) => name.source !== 'openstates')
    .concat(report.unresolved.sponsors.filter((name) => name.source !== 'openstates'))
    .map((name) => `'${name.name}' ×${name.rows}`);
  return check(
    'federal-people-resolved',
    positions.unresolved + sponsorships.unresolved > 0 ? 'fail' : 'pass',
    `${count(positions.unresolved)} of ${count(positions.total)} positions and ${count(sponsorships.unresolved)} of ${count(sponsorships.total)} sponsorships unresolved${names.length > 0 ? `: ${listed(names)}` : ''}`,
    '0 unresolved live federal positions and sponsorships',
  );
}

function federalDelegationPositions(report: QaReportSections): QaCheck {
  const groups = report.votes.filter(
    (group) => !isIndianaVoteGroup(group) && group.positionCountMismatches > 0,
  );
  const mismatches = groups.reduce((total, group) => total + group.positionCountMismatches, 0);
  const federalVotes = report.votes
    .filter((group) => !isIndianaVoteGroup(group))
    .reduce((total, group) => total + group.votes, 0);
  return check(
    'federal-delegation-positions',
    mismatches > 0 ? 'fail' : 'pass',
    mismatches > 0
      ? `${count(mismatches)} of ${count(federalVotes)} live federal votes: ${listed(groups.map((group) => `${groupLabel(group)} ${group.positionCountMismatches} (e.g. ${group.examples.positionCountMismatches.slice(0, 3).join(', ')})`))}`
      : `${count(federalVotes)} live federal votes, each with one position per seated Indiana member`,
    'each live federal vote has as many Indiana positions as Indiana members of the chamber holding a live term on its date',
  );
}

function federalPartialBills(report: QaReportSections): QaCheck {
  const federal = report.bills.filter((group) => group.level === 'federal');
  const linked = federal.reduce((total, group) => total + group.partialLinked, 0);
  const partial = federal.reduce((total, group) => total + group.partial, 0);
  return check(
    'federal-partial-bills',
    linked > 0 ? 'warn' : 'pass',
    `${count(linked)} partial bills with a live Indiana sponsorship or vote (${count(partial)} partial of ${count(federal.reduce((total, group) => total + group.bills, 0))})`,
    '0 partial federal bills with a live Indiana sponsorship or a live vote (run --hydrate)',
  );
}

function federalDetailPending(report: QaReportSections, thresholds: QaThresholds): QaCheck {
  const warnRuns = thresholds.federalDetailPendingRunsWarn;
  const failRuns = 2 * warnRuns;
  const entries = report.federalDetailPending;
  const most = entries.reduce((max, entry) => Math.max(max, entry.maxRunsSinceCreated), 0);
  const partial = entries.reduce((total, entry) => total + entry.partialBills, 0);
  const overdue = entries.reduce((total, entry) => total + entry.overdueAtWarn, 0);
  const oldest = entries
    .flatMap((entry) => entry.overdue)
    .reduce<QaPendingFederalBill | undefined>(
      (best, bill) =>
        best === undefined || bill.runsSinceCreated > best.runsSinceCreated ? bill : best,
      undefined,
    );
  const status: QaCheckStatus = most >= failRuns ? 'fail' : most >= warnRuns ? 'warn' : 'pass';
  const congresses = entries.map((entry) => entry.congress);
  const congressHint = congresses.length === 0 ? '<congress>' : listedWithAnd(congresses);
  return check(
    'federal-detail-pending',
    status,
    partial === 0
      ? 'no federal bill without detail'
      : status === 'pass'
        ? `${count(partial)} partial federal bills, none after ≥ ${warnRuns} bills runs (most: ${most})`
        : `${count(overdue)} federal bills without detail after ≥ ${warnRuns} bills runs (oldest: ${oldest?.slug ?? '?'} after ${most} runs); ${count(partial)} partial in total`,
    `no federal bill without detail after ${warnRuns} completed bills runs (warn) / ${failRuns} (fail); run: just ingest federal --congress ${congressHint} --only bills --hydrate`,
  );
}

function clerkSourcedVotes(report: QaReportSections, thresholds: QaThresholds): QaCheck {
  const house = report.votes.filter(
    (group) => group.source === 'congress_gov' && group.chamber === 'house',
  );
  const over = house.filter(
    (group) => group.clerkSourced > thresholds.clerkSourcedVotesPerSessionMax,
  );
  return check(
    'clerk-sourced-votes',
    over.length > 0 ? 'warn' : 'pass',
    house.length === 0
      ? 'no House votes'
      : house.map((group) => `${groupLabel(group)} ${group.clerkSourced}`).join(', '),
    `≤ ${thresholds.clerkSourcedVotesPerSessionMax} Clerk-sourced live House votes per session (above it, implement P4's backoff)`,
  );
}

function houseVoteTallies(report: QaReportSections, thresholds: QaThresholds): QaCheck {
  const groups = report.votes.filter(
    (group) => group.source === 'congress_gov' && group.chamber === 'house',
  );
  const implausible = groups.reduce((total, group) => total + group.implausibleTallies, 0);
  const examples = groups.flatMap((group) => group.examples.implausibleTallies);
  return check(
    'house-vote-tallies',
    implausible > 0 ? 'warn' : 'pass',
    implausible > 0 ? `${implausible} votes (e.g. ${listed(examples)})` : 'none below the minimum',
    `every live House vote's yes + no + present + not voting ≥ ${thresholds.houseVoteTallyMin}`,
  );
}

function identifierConflicts(report: QaReportSections): QaCheck {
  const { identity } = report;
  const missing = identity.federalMissingIdentifiers.map(
    (member) => `${member.name} (${member.chamber}) lacks ${member.missing.join(' and ')}`,
  );
  const warnings = [
    ...identity.indianaPersonIdConflicts.map(
      (conflict) => `${conflict.personId} claimed by ${conflict.legislators.join(' and ')}`,
    ),
    ...identity.federalIdentifiersOnStateLegislators.map(
      (holder) => `${holder.scheme} ${holder.value} on state legislator ${holder.name}`,
    ),
    ...((identity.crosswalk.conflicts ?? 0) > 0
      ? [`the latest crosswalk planned around ${identity.crosswalk.conflicts} conflicts`]
      : []),
  ];
  return check(
    'identifier-conflicts',
    missing.length > 0 ? 'fail' : warnings.length > 0 ? 'warn' : 'pass',
    missing.length + warnings.length === 0
      ? `none (latest crosswalk: ${identity.crosswalk.status ?? 'never run'})`
      : listed([...missing, ...warnings]),
    'every tracked member has bioguide and every senator lis (fail); no person-id conflict, no federal identifier on a state legislator, 0 crosswalk conflicts (warn)',
  );
}

function latestActionDrift(report: QaReportSections): QaCheck {
  const drifted = report.latestActionDrift.filter((entry) => entry.drifted > 0);
  return check(
    'latest-action-drift',
    drifted.length > 0 ? 'fail' : 'pass',
    report.latestActionDrift.length === 0
      ? 'no bills'
      : report.latestActionDrift
          .map(
            (entry) =>
              `${entry.source} ${count(entry.drifted)} of ${count(entry.billsWithLiveActions)}${entry.exampleSlugs.length > 0 ? ` (${entry.exampleSlugs.join(', ')}${entry.drifted > entry.exampleSlugs.length ? ' …' : ''})` : ''}`,
          )
          .join('; '),
    '0 bills whose latest_action_* differs from the newest live action (fix: just ingest repair-latest-actions)',
  );
}

/** Pure: every check of `QA_CHECK_IDS`, in that order. */
export function evaluateQaChecks(
  report: QaReportSections,
  thresholds: QaThresholds = QA_THRESHOLDS,
): readonly QaCheck[] {
  const checks: Readonly<Record<QaCheckId, () => QaCheck>> = {
    'latest-runs-succeeded': () => latestRunsSucceeded(report),
    'no-stale-running-runs': () => noStaleRunningRuns(report, thresholds),
    'failed-items': () => failedItems(report),
    'expired-watermark-holds': () => expiredWatermarkHolds(report),
    'indiana-roster': () => indianaRoster(report, thresholds),
    'indiana-votes-have-positions': () => indianaVotesHavePositions(report),
    'indiana-voters-resolved': () =>
      rateCheck(
        'indiana-voters-resolved',
        rateOf(report.unresolved.rates, 'state', 'positions'),
        thresholds.indianaUnresolvedPositionRateMax,
        'positions',
      ),
    'indiana-voter-name-concentration': () => indianaVoterNameConcentration(report, thresholds),
    'indiana-voter-chamber-mismatch': () => indianaVoterChamberMismatch(report),
    'indiana-open-first-term-seating': () => indianaOpenFirstTermSeating(report),
    'indiana-sponsors-resolved': () =>
      rateCheck(
        'indiana-sponsors-resolved',
        rateOf(report.unresolved.rates, 'state', 'sponsorships'),
        thresholds.indianaUnresolvedSponsorshipRateMax,
        'sponsorships',
      ),
    'indiana-digest-coverage': () => indianaDigestCoverage(report, thresholds),
    'presiding-officer': () => presidingOfficer(report, thresholds),
    'indiana-votes-moved': () => indianaVotesMoved(report),
    'votes-without-bills': () => votesWithoutBills(report),
    'federal-delegation': () => federalDelegation(report, thresholds),
    'federal-people-resolved': () => federalPeopleResolved(report),
    'federal-delegation-positions': () => federalDelegationPositions(report),
    'federal-partial-bills': () => federalPartialBills(report),
    'federal-detail-pending': () => federalDetailPending(report, thresholds),
    'clerk-sourced-votes': () => clerkSourcedVotes(report, thresholds),
    'house-vote-tallies': () => houseVoteTallies(report, thresholds),
    'identifier-conflicts': () => identifierConflicts(report),
    'latest-action-drift': () => latestActionDrift(report),
    'summaries-official-only': () => summariesOfficialOnly(report),
  };
  return QA_CHECK_IDS.map((id) => checks[id]());
}

/** True when any check failed: `just qa` exits 3. */
export function hasFailingCheck(checks: readonly QaCheck[]): boolean {
  return checks.some((qaCheck) => qaCheck.status === 'fail');
}
