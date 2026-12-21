/**
 * Collects the QA report: every section inside one `repeatable read, read only` transaction, so the
 * report is one consistent snapshot and a write is impossible. Some sections read removed rows on
 * purpose (M1-10 §4.6 rule 3); each such query says so in a comment. QA never calls a source.
 */
import { type Database, withTransaction } from '@just-us/db';
import type { Clock } from '@just-us/shared';
import { congressForDate } from '../federal/calendar.js';
import { toIndianaLocalDate } from '../indiana/map/calendar-dates.js';
import { evaluateQaChecks } from './evaluate-qa-checks.js';
import { QA_REPORT_SCHEMA_VERSION, type QaReport } from './qa-report.js';
import { readBillGroups } from './sections/bills.js';
import { readIndianaDigestCoverage, readSummaryProvenance } from './sections/digests.js';
import { readFederalDetailPending } from './sections/federal-detail-pending.js';
import { readIdentity } from './sections/identity.js';
import { readScopeRuns } from './sections/ingest-runs.js';
import { readLatestActionDriftSection } from './sections/latest-action-drift.js';
import {
  readIndianaOpenTermStarts,
  readOpenFirstTermSeatings,
  readOpenFirstTermSeatingTotals,
} from './sections/open-first-term-seating.js';
import { readPresidingOfficerCredits } from './sections/presiding-officer.js';
import { readRemovals } from './sections/removals.js';
import {
  readFederalDelegation,
  readIndianaSeats,
  readSessions,
} from './sections/sessions-and-roster.js';
import { readTableCounts } from './sections/table-counts.js';
import { readUnresolved } from './sections/unresolved.js';
import { readVoterChamberMismatches } from './sections/voter-chamber-mismatch.js';
import { readVoteGroups } from './sections/votes.js';

/** What QA needs: the database and the clock that dates the report. */
export interface QaDependencies {
  readonly db: Database;
  readonly clock: Pick<Clock, 'now'>;
}

/**
 * Every section inside one `repeatable read, read only` transaction: one consistent snapshot, and a
 * write is impossible. The checks are evaluated over the collected sections.
 */
export async function collectQaReport(deps: QaDependencies): Promise<QaReport> {
  const now = new Date(deps.clock.now());
  const sections = await withTransaction(
    deps.db,
    async (transaction) => {
      const tables = await readTableCounts(transaction);
      const sessions = await readSessions(transaction);
      const indianaDate = toIndianaLocalDate(now);
      const congress = congressForDate(now);
      const indiana = await readIndianaSeats(transaction, indianaDate);
      const members = await readFederalDelegation(transaction, congress);
      const bills = await readBillGroups(transaction);
      const federalDetailPending = await readFederalDetailPending(transaction);
      const latestActionDrift = await readLatestActionDriftSection(transaction);
      const digests = await readIndianaDigestCoverage(transaction);
      const summaryProvenance = await readSummaryProvenance(transaction);
      const votes = await readVoteGroups(transaction);
      const unresolved = await readUnresolved(transaction);
      const presidingOfficer = await readPresidingOfficerCredits(transaction);
      const voterChamberMismatches = await readVoterChamberMismatches(transaction);
      const openFirstTermSeatings = await readOpenFirstTermSeatings(transaction);
      const openFirstTermSeatingTotals = await readOpenFirstTermSeatingTotals(transaction);
      const indianaOpenTermStarts = await readIndianaOpenTermStarts(transaction);
      const removals = await readRemovals(transaction);
      const identity = await readIdentity(transaction, members);
      const runs = await readScopeRuns(transaction, now, votes);
      return {
        tables,
        sessions,
        roster: { indianaDate, indiana, federal: { congress, members } },
        bills,
        federalDetailPending,
        latestActionDrift,
        digests,
        summaryProvenance,
        votes,
        unresolved,
        presidingOfficer,
        voterChamberMismatches,
        openFirstTermSeatings,
        openFirstTermSeatingTotals,
        indianaOpenTermStarts,
        removals,
        identity,
        runs,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
  const withoutChecks = {
    schemaVersion: QA_REPORT_SCHEMA_VERSION,
    generatedAt: now.toISOString(),
    ...sections,
  };
  return { ...withoutChecks, checks: evaluateQaChecks(withoutChecks) };
}
