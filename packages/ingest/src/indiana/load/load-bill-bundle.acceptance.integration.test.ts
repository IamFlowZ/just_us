/**
 * Acceptance tests for AC3 ("children replaced as sets by natural keys; vote events deduplicated by
 * a natural key"), the soft-delete contract (a vanished vote/sponsorship is marked `removed_at`, not
 * deleted; another bill's votes are untouched by a scoped replace; a reappearing vote is restored
 * with the same id; `withDeletesForbidden` around a full bill load), the attack-list item "a
 * hash-keyed vote later gaining a roll-call number (re-keyed without duplication)", and idempotency
 * (an API load twice yields identical row ids and counts).
 */
import { bills, billVersions, seedAll, sponsorships, votePositions, votes } from '@just-us/db';
import { useTestDatabase, withDeletesForbidden } from '@just-us/db/testing';
import { and, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenStatesBillDto, OpenStatesVoteEventDto } from '../client/dtos.js';
import { buildVoterDirectory } from '../resolve/voter-directory.js';
import { bundleOf, readSession2026Id, withRegeneratedUuids } from '../test-support/bill-bundles.js';
import { recordedBill } from '../test-support/recorded-fixtures.js';
import { loadBillBundle } from './load-bill-bundle.js';
import { readExistingBillState } from './read-existing-bill-state.js';

// An empty directory, not test-support's recordedDirectory(): that helper's legislator ids are
// synthetic "L:<person id>" placeholders for pure-mapping tests (map-bill.acceptance.test.ts,
// resolve-vote-positions.acceptance.test.ts) and are not real legislators.id uuids, so they cannot
// be written to sponsorships.legislator_id / vote_positions.legislator_id here. None of this file's
// assertions depend on sponsor/voter resolution (that is covered by the tests above), only on
// soft-delete, idempotency and enrichment-column mechanics, so an empty directory (every position
// left unresolved with legislator_id null) preserves every assertion's intent unchanged.
function unresolvedDirectory() {
  return buildVoterDirectory([]);
}

const access = useTestDatabase();

beforeEach(async () => {
  await seedAll(access.db);
});

async function readBillId(sourceId: string): Promise<string> {
  const [row] = await access.db
    .select({ id: bills.id })
    .from(bills)
    .where(and(eq(bills.source, 'openstates'), eq(bills.sourceId, sourceId)));
  if (row === undefined) {
    throw new Error(`No bill loaded for source id ${sourceId}`);
  }
  return row.id;
}

const SENATE_ORG = { id: 'org-senate', name: 'Senate', classification: 'upper' } as const;

function singleVoteBillDto(
  voteSources: readonly { readonly url: string; readonly note?: string }[],
): OpenStatesBillDto {
  const vote: OpenStatesVoteEventDto = {
    id: 'ocd-vote/11111111-1111-1111-1111-111111111111',
    identifier: '',
    motion_text: 'HB 9099 - Test - 3rd Reading',
    motion_classification: ['passage'],
    start_date: '2026-01-10T11:00:00-05:00',
    result: 'pass',
    organization: SENATE_ORG,
    votes: [{ id: 'pv1', option: 'yes', voter_name: 'Someone Voter', voter: null }],
    counts: [{ option: 'yes', value: 1 }],
    sources: voteSources.map((source) => ({ url: source.url, note: source.note ?? '' })),
  };
  return {
    id: 'ocd-bill/99999999-9999-9999-9999-999999999999',
    session: '2026',
    identifier: 'HB 9099',
    title: 'A rekeying test bill',
    from_organization: SENATE_ORG,
    classification: ['bill'],
    subject: [],
    updated_at: '2026-01-01T00:00:00.000Z',
    openstates_url: '',
    abstracts: [],
    sources: [],
    sponsorships: [],
    actions: [
      {
        id: 'a1',
        organization: SENATE_ORG,
        description: 'First reading',
        date: '2026-01-05',
        classification: [],
        order: 1,
      },
    ],
    versions: [],
    votes: [vote],
  };
}

describe('loadBillBundle (AC3): real bills, idempotency', () => {
  it('loads HB 1065 (sponsorships, actions, versions, votes+positions); a second identical load is a no-op', async () => {
    const sessionId = await readSession2026Id(access.db);
    const directory = unresolvedDirectory();
    const bundle = bundleOf(recordedBill('HB 1065'), sessionId, { directory });

    const outcome1 = await loadBillBundle(access.db, bundle, null);
    expect(outcome1.billOutcome).toBe('inserted');
    expect(outcome1.votesProvided).toBe(true);
    expect(outcome1.votesInserted).toBeGreaterThan(0);
    expect(outcome1.sponsorships.inserted).toBeGreaterThan(0);
    expect(outcome1.actions.inserted).toBeGreaterThan(0);

    const existing = await readExistingBillState(access.db, bundle.bill.sourceId);
    const outcome2 = await loadBillBundle(access.db, bundle, existing);

    expect(outcome2.billId).toBe(outcome1.billId);
    expect(outcome2.billOutcome).toBe('unchanged');
    expect(outcome2.sponsorships).toEqual({
      inserted: 0,
      updated: 0,
      unchanged: outcome1.sponsorships.inserted,
      restored: 0,
      removed: 0,
    });
    expect(outcome2.votesInserted).toBe(0);
    expect(outcome2.votesChanged).toBe(0);
    expect(outcome2.votesRemoved).toBe(0);
    expect(outcome2.votesUnchanged).toBe(outcome1.votesInserted);
  });

  it('re-run is idempotent even when upstream regenerates every sub-object UUID (same row ids, same counts)', async () => {
    const sessionId = await readSession2026Id(access.db);
    const directory = unresolvedDirectory();
    const original = recordedBill('HB 1065');
    const bundle1 = bundleOf(original, sessionId, { directory });
    const outcome1 = await loadBillBundle(access.db, bundle1, null);

    const existing = await readExistingBillState(access.db, bundle1.bill.sourceId);
    const bundle2 = bundleOf(withRegeneratedUuids(original), sessionId, { directory });
    const outcome2 = await loadBillBundle(access.db, bundle2, existing);

    expect(outcome2.billId).toBe(outcome1.billId);
    expect(outcome2.votesInserted).toBe(0);
    expect(outcome2.votesRemoved).toBe(0);

    const rows = await access.db.select().from(votes).where(eq(votes.billId, outcome1.billId));
    expect(rows).toHaveLength(outcome1.votesInserted);
  });

  it('two independent mapBillRecord + loadBillBundle passes over the same bill converge on identical ids', async () => {
    // True bulk-vs-API adapter convergence is exercised separately in
    // command/bulk-archive-source.acceptance.integration.test.ts against the real bulk zip; this is
    // the loader-level half of that guarantee: re-mapping and reloading from scratch never changes
    // an existing row's id.
    const sessionId = await readSession2026Id(access.db);
    const directory = unresolvedDirectory();
    const bill = recordedBill('SB 164');
    const first = await loadBillBundle(access.db, bundleOf(bill, sessionId, { directory }), null);
    const existing = await readExistingBillState(
      access.db,
      bundleOf(bill, sessionId, { directory }).bill.sourceId,
    );
    const second = await loadBillBundle(
      access.db,
      bundleOf(bill, sessionId, { directory }),
      existing,
    );
    expect(second.billId).toBe(first.billId);
  });
});

describe('loadBillBundle: soft-delete contract (design rule 6 / M1-10)', () => {
  it('marks a withdrawn sponsorship removed_at (never deletes it) and restores it with the SAME id if it reappears', async () => {
    const sessionId = await readSession2026Id(access.db);
    const directory = unresolvedDirectory();
    const original = recordedBill('HB 1032');
    expect(original.sponsorships.length).toBeGreaterThan(1);
    const withdrawn: OpenStatesBillDto = {
      ...original,
      sponsorships: original.sponsorships.slice(1),
    };

    const fullBundle = bundleOf(original, sessionId, { directory });
    await loadBillBundle(access.db, fullBundle, null);
    const billId = await readBillId(fullBundle.bill.sourceId);
    const before = await access.db
      .select()
      .from(sponsorships)
      .where(eq(sponsorships.billId, billId));

    const existing1 = await readExistingBillState(access.db, fullBundle.bill.sourceId);
    await loadBillBundle(access.db, bundleOf(withdrawn, sessionId, { directory }), existing1);
    const afterWithdrawal = await access.db
      .select()
      .from(sponsorships)
      .where(eq(sponsorships.billId, billId));
    expect(afterWithdrawal).toHaveLength(before.length); // still present: never deleted
    expect(afterWithdrawal.filter((row) => row.removedAt !== null)).toHaveLength(1);

    const existing2 = await readExistingBillState(access.db, fullBundle.bill.sourceId);
    await loadBillBundle(access.db, fullBundle, existing2);
    const afterRestore = await access.db
      .select()
      .from(sponsorships)
      .where(eq(sponsorships.billId, billId));
    expect(afterRestore.every((row) => row.removedAt === null)).toBe(true);
    expect(afterRestore.map((row) => row.id).sort()).toEqual(before.map((row) => row.id).sort());
  });

  it('marks a vanished vote removed_at, leaves its positions untouched, and restores the SAME vote id on reappearance', async () => {
    const sessionId = await readSession2026Id(access.db);
    const directory = unresolvedDirectory();
    const original = recordedBill('HB 1032');
    expect(original.votes.length).toBeGreaterThanOrEqual(2);
    const droppedVote = original.votes[0];
    const reduced: OpenStatesBillDto = { ...original, votes: original.votes.slice(1) };

    const fullBundle = bundleOf(original, sessionId, { directory });
    await loadBillBundle(access.db, fullBundle, null);
    const billId = await readBillId(fullBundle.bill.sourceId);
    const beforeRows = await access.db.select().from(votes).where(eq(votes.billId, billId));
    expect(beforeRows).toHaveLength(original.votes.length);
    const positionsBefore = await access.db
      .select()
      .from(votePositions)
      .where(
        inArray(
          votePositions.voteId,
          beforeRows.map((row) => row.id),
        ),
      );

    const existing1 = await readExistingBillState(access.db, fullBundle.bill.sourceId);
    const reduceOutcome = await loadBillBundle(
      access.db,
      bundleOf(reduced, sessionId, { directory }),
      existing1,
    );
    expect(reduceOutcome.votesRemoved).toBe(1);

    const afterReduce = await access.db.select().from(votes).where(eq(votes.billId, billId));
    expect(afterReduce).toHaveLength(original.votes.length); // still N rows: nothing deleted
    const removedRow = afterReduce.find((row) => row.removedAt !== null);
    expect(afterReduce.filter((row) => row.removedAt === null)).toHaveLength(
      original.votes.length - 1,
    );
    expect(removedRow?.question).toBe(droppedVote?.motion_text);
    const originalRowForDropped = beforeRows.find(
      (row) => row.question === droppedVote?.motion_text,
    );
    expect(removedRow?.id).toBe(originalRowForDropped?.id); // marked in place, not re-created

    // Positions of the now-removed vote stay exactly as they were (design: "left as they are").
    const positionsAfterReduce = await access.db
      .select()
      .from(votePositions)
      .where(
        inArray(
          votePositions.voteId,
          beforeRows.map((row) => row.id),
        ),
      );
    expect(positionsAfterReduce).toHaveLength(positionsBefore.length);
    expect(positionsAfterReduce.every((position) => position.removedAt === null)).toBe(true);

    const existing2 = await readExistingBillState(access.db, fullBundle.bill.sourceId);
    const restoreOutcome = await loadBillBundle(access.db, fullBundle, existing2);
    expect(restoreOutcome.votesRestored).toBe(1);
    const finalRows = await access.db.select().from(votes).where(eq(votes.billId, billId));
    expect(finalRows).toHaveLength(original.votes.length);
    expect(finalRows.every((row) => row.removedAt === null)).toBe(true);
    expect(finalRows.find((row) => row.question === droppedVote?.motion_text)?.id).toBe(
      removedRow?.id,
    );
  });

  it("a scoped vote replacement for one bill never touches another bill's votes (independent check)", async () => {
    const sessionId = await readSession2026Id(access.db);
    const directory = unresolvedDirectory();
    const hb1065 = bundleOf(recordedBill('HB 1065'), sessionId, { directory });
    const sb164 = bundleOf(recordedBill('SB 164'), sessionId, { directory });
    await loadBillBundle(access.db, hb1065, null);
    await loadBillBundle(access.db, sb164, null);

    const sb164BillId = await readBillId(sb164.bill.sourceId);
    const sb164VotesBefore = await access.db
      .select()
      .from(votes)
      .where(eq(votes.billId, sb164BillId));

    const originalHb1065 = recordedBill('HB 1065');
    const shrunkHb1065: OpenStatesBillDto = {
      ...originalHb1065,
      votes: originalHb1065.votes.slice(0, 1),
    };
    const existing = await readExistingBillState(access.db, hb1065.bill.sourceId);
    await loadBillBundle(access.db, bundleOf(shrunkHb1065, sessionId, { directory }), existing);

    const sb164VotesAfter = await access.db
      .select()
      .from(votes)
      .where(eq(votes.billId, sb164BillId));
    expect(sb164VotesAfter).toEqual(sb164VotesBefore);
  });

  it('withDeletesForbidden proves a full bill reload with shrinking child sets never issues a DELETE', async () => {
    const sessionId = await readSession2026Id(access.db);
    const directory = unresolvedDirectory();
    const original = recordedBill('HB 1032');
    const shrunk: OpenStatesBillDto = {
      ...original,
      sponsorships: original.sponsorships.slice(1),
      votes: original.votes.slice(0, Math.max(0, original.votes.length - 1)),
    };

    await withDeletesForbidden(
      access.pool,
      ['votes', 'vote_positions', 'sponsorships', 'bill_actions', 'bill_versions'],
      async () => {
        const bundle1 = bundleOf(original, sessionId, { directory });
        await loadBillBundle(access.db, bundle1, null);
        const existing = await readExistingBillState(access.db, bundle1.bill.sourceId);
        await loadBillBundle(access.db, bundleOf(shrunk, sessionId, { directory }), existing);
      },
    );
  });
});

describe('loadBillBundle (attack list): a hash-keyed vote later gaining a roll-call number', () => {
  it('re-keys without duplication: the old hash-keyed row is marked removed, a new roll-call-keyed row is inserted', async () => {
    const sessionId = await readSession2026Id(access.db);
    const directory = unresolvedDirectory();

    const withoutRollCall = bundleOf(singleVoteBillDto([]), sessionId, { directory });
    expect(withoutRollCall.votes?.[0]?.vote.sourceId).toMatch(/^in:2026:senate:h:[0-9a-f]{16}$/);
    await loadBillBundle(access.db, withoutRollCall, null);
    const billId = await readBillId(withoutRollCall.bill.sourceId);
    const [hashRow] = await access.db.select().from(votes).where(eq(votes.billId, billId));
    expect(hashRow?.removedAt).toBeNull();

    const withRollCall = bundleOf(
      singleVoteBillDto([
        {
          url: 'https://iga.in.gov/pdf-documents/124/2026/senate/bills/HB9099/rollcalls/HB9099.500_S.pdf',
        },
      ]),
      sessionId,
      { directory },
    );
    expect(withRollCall.votes?.[0]?.vote.sourceId).toBe('in:2026:senate:rc:500');

    const existing = await readExistingBillState(access.db, withRollCall.bill.sourceId);
    const outcome = await loadBillBundle(access.db, withRollCall, existing);
    expect(outcome.votesInserted).toBe(1);
    expect(outcome.votesRemoved).toBe(1);

    const allRows = await access.db.select().from(votes).where(eq(votes.billId, billId));
    expect(allRows).toHaveLength(2); // re-keyed, never duplicated into more than old+new
    const live = allRows.filter((row) => row.removedAt === null);
    expect(live).toHaveLength(1);
    expect(live[0]?.sourceId).toBe('in:2026:senate:rc:500');
    const removed = allRows.find((row) => row.removedAt !== null);
    expect(removed?.id).toBe(hashRow?.id); // the OLD row, marked in place
    expect(removed?.sourceId).toBe(hashRow?.sourceId);
  });
});

describe('loadBillBundle: enrichment columns owned by later stages are never reset (R4-equivalent)', () => {
  it('preserves bills.status/significance, bill_versions.text_content and votes.significance across a reload', async () => {
    const sessionId = await readSession2026Id(access.db);
    const directory = unresolvedDirectory();
    const bundle = bundleOf(recordedBill('HB 1065'), sessionId, { directory });
    await loadBillBundle(access.db, bundle, null);
    const billId = await readBillId(bundle.bill.sourceId);

    await access.db
      .update(bills)
      .set({ status: 'enacted', significance: 80, significanceSource: 'human' })
      .where(eq(bills.id, billId));
    const [firstVersion] = await access.db
      .select()
      .from(billVersions)
      .where(eq(billVersions.billId, billId))
      .limit(1);
    if (firstVersion !== undefined) {
      await access.db
        .update(billVersions)
        .set({ textContent: 'manually set text', textSha256: 'deadbeef' })
        .where(eq(billVersions.id, firstVersion.id));
    }
    const [firstVote] = await access.db
      .select()
      .from(votes)
      .where(eq(votes.billId, billId))
      .limit(1);
    if (firstVote !== undefined) {
      await access.db
        .update(votes)
        .set({ significance: 42, significanceSource: 'llm' })
        .where(eq(votes.id, firstVote.id));
    }

    const existing = await readExistingBillState(access.db, bundle.bill.sourceId);
    await loadBillBundle(access.db, bundle, existing);

    const [reloadedBill] = await access.db.select().from(bills).where(eq(bills.id, billId));
    expect(reloadedBill?.status).toBe('enacted');
    expect(reloadedBill?.significance).toBe(80);
    if (firstVersion !== undefined) {
      const [reloadedVersion] = await access.db
        .select()
        .from(billVersions)
        .where(eq(billVersions.id, firstVersion.id));
      expect(reloadedVersion?.textContent).toBe('manually set text');
    }
    if (firstVote !== undefined) {
      const [reloadedVote] = await access.db.select().from(votes).where(eq(votes.id, firstVote.id));
      expect(reloadedVote?.significance).toBe(42);
    }
  });
});
