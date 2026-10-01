/**
 * Independent acceptance tests for the card prompt's soft-delete contract item 3: "a vote that
 * vanishes from the menu on a full pass is marked removed_at (not deleted); reappearing -> restored
 * with the same id; positions under a removed vote hidden by notRemoved; withDeletesForbidden
 * around a session run."
 *
 * This is the project-wide soft-delete convention (CLAUDE.md "Deletion"; the M1-10 addendum
 * appended to docs/design/M1-05-senate-votes.md: "Every read over a removable table (…votes…)
 * applies notRemoved… This applies to… Vanished [rows] are therefore marked, not deleted"; the
 * `votes.removed_at` column comment in packages/db/src/schema/votes.ts: "Set when the vote vanishes
 * from its source"). `votes` is listed as a removable table in schema.md's Loader contract, and
 * `upsertBySourceKey` restores a removed row on the source's next mention (schema.md §"Loader
 * contract"; docs/design/M1-10-soft-deletes.md §3.8/§4.3) — so the restore half of this contract
 * has a real, generic implementation to exercise, even though (per the findings below) nothing in
 * this card currently marks a vote removed in the first place.
 */
import type { Database } from '@just-us/db';
import { notRemoved, votePositions, votes } from '@just-us/db';
import { withDeletesForbidden } from '@just-us/db/testing';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { insertFederalLegislators } from './testing/database-fixtures.js';
import { MENU_119_2, menuBefore244, useStepHarness } from './testing/step-harness.js';

async function storedVote(
  db: Database,
  sourceId: string,
): Promise<typeof votes.$inferSelect | undefined> {
  const [row] = await db.select().from(votes).where(eq(votes.sourceId, sourceId));
  return row;
}

describe('runSenateVotesStep: soft-delete contract — a vote vanishing from a full-pass menu', () => {
  const step = useStepHarness();
  beforeEach(async () => {
    await insertFederalLegislators(step.database.db);
  });

  it('DEFECT: a vote missing from the menu on a full pass must be marked removed_at, not left live', async () => {
    await step.run();
    const before = await storedVote(step.database.db, '119-2-00244');
    expect(before?.removedAt).toBeNull();

    // Force a second full pass whose menu no longer lists vote 244 (as if it had been withdrawn
    // from the record), inside withDeletesForbidden so that if a fix ever reaches for DELETE
    // instead of markRowsRemoved, this test still catches it.
    const full = await withDeletesForbidden(step.database.pool, ['votes', 'vote_positions'], () =>
      step.run(
        { refresh: true },
        new Map([[MENU_119_2, menuBefore244(new Date('2026-10-04T00:00:00Z'))]]),
      ),
    );

    const after = await storedVote(step.database.db, '119-2-00244');
    // Per the project-wide soft-delete convention and the M1-10 addendum to this card's own design,
    // a vote that vanishes from a full-pass menu must be marked removed_at (never hard-deleted, but
    // also never simply left as if nothing happened). Today it is left fully live: `removedAt` is
    // still null, and `runSenateVotesSession` only logs a warning (see plan-vote-fetches.ts's
    // `knownMissingFromMenu` and its "warn, never removed (M1-10 addendum)" comment, and
    // senate-votes-step.full-pass.integration.test.ts's own "never removes a stored vote that
    // vanished from the menu (warns instead)" test, which asserts the opposite of this one).
    expect(after?.removedAt).not.toBeNull();
    // It must also be reflected in the run's counts (the `removed` field exists precisely for
    // this), not only in a log line.
    expect(full.outcome.votes.counts.removed).toBeGreaterThan(0);
  });

  it('sanity: the vanished vote is at least still reported (warned about) and never silently dropped', async () => {
    await step.run();
    const full = await step.run(
      { refresh: true },
      new Map([[MENU_119_2, menuBefore244(new Date('2026-10-04T00:00:00Z'))]]),
    );
    expect(full.logs.some((line) => String(line.msg ?? '').includes('missing from the menu'))).toBe(
      true,
    );
    // Whatever its removed_at ends up being, the row itself is never deleted outright.
    expect(await storedVote(step.database.db, '119-2-00244')).toBeDefined();
  });
});

describe('runSenateVotesStep: soft-delete contract — restoring a reappeared vote', () => {
  const step = useStepHarness();
  beforeEach(async () => {
    await insertFederalLegislators(step.database.db);
  });

  it('a vote manually marked removed is restored in place (same id) once it is loaded again', async () => {
    await step.run();
    const before = await storedVote(step.database.db, '119-2-00244');
    if (before === undefined) throw new Error('vote 244 was not loaded by the first run');

    // Simulate the missing half of the contract above having already happened (by whatever means):
    // mark the row removed directly, the way `markRowsRemoved` would.
    await step.database.db
      .update(votes)
      .set({ removedAt: new Date() })
      .where(eq(votes.id, before.id));
    expect((await storedVote(step.database.db, '119-2-00244'))?.removedAt).not.toBeNull();

    // A full pass that lists 244 again must restore it: `findKnownSenateVotes` filters
    // notRemoved(votes), so the removed row is invisible to `known` and is planned as "new"; the
    // loader's upsertBySourceKey then finds the removed (source, source_id) pair and restores it in
    // place per the M1-10 loader contract, even though its content has not changed.
    const restored = await step.run({ refresh: true });

    const after = await storedVote(step.database.db, '119-2-00244');
    expect(after?.removedAt).toBeNull();
    expect(after?.id).toBe(before.id); // restored in place, never re-inserted under a new id
    expect(restored.outcome.votes.counts.restored).toBeGreaterThan(0);
  });
});

describe('runSenateVotesStep: soft-delete contract — positions hidden under a removed vote', () => {
  const step = useStepHarness();
  beforeEach(async () => {
    await insertFederalLegislators(step.database.db);
  });

  it('notRemoved(votes) hides a live position whose parent vote is removed, and un-hides it once restored', async () => {
    await step.run();
    const vote = await storedVote(step.database.db, '119-2-00244');
    if (vote === undefined) throw new Error('vote 244 was not loaded');

    const visiblePositions = () =>
      step.database.db
        .select({ id: votePositions.id })
        .from(votePositions)
        .innerJoin(votes, eq(votePositions.voteId, votes.id))
        .where(and(eq(votes.sourceId, '119-2-00244'), notRemoved(votes)));

    expect(await visiblePositions()).toHaveLength(2); // Young and Banks, per fixture 244

    await step.database.db
      .update(votes)
      .set({ removedAt: new Date() })
      .where(eq(votes.id, vote.id));

    // The positions themselves are untouched (design rule: removal does not cascade to children —
    // "a vote that returns comes back whole, because its positions were never touched"), but a read
    // that joins through the removable parent must hide them.
    const rawPositionRows = await step.database.db
      .select({ id: votePositions.id, removedAt: votePositions.removedAt })
      .from(votePositions)
      .where(eq(votePositions.voteId, vote.id));
    expect(rawPositionRows).toHaveLength(2);
    expect(rawPositionRows.every((position) => position.removedAt === null)).toBe(true);
    expect(await visiblePositions()).toHaveLength(0);

    // Un-remove the vote directly (as a restore would) and confirm the positions are visible again,
    // with the very same ids: nothing about them ever changed.
    await step.database.db.update(votes).set({ removedAt: null }).where(eq(votes.id, vote.id));
    const visibleAgain = await visiblePositions();
    expect(visibleAgain.map((position) => position.id).toSorted()).toEqual(
      rawPositionRows.map((position) => position.id).toSorted(),
    );
  });
});
