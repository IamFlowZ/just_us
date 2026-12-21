/**
 * M2-14 through the ingest command: the recorded SCR 1 payload (upstream puts Rep. Blake Johnson's
 * House id on the Senate "Johnson") loads with the position credited to Sen. Tyler Johnson. A
 * database in today's dev state (Blake credited, Tyler's row removed) is repaired by a `--full`
 * re-run through set replacement: Blake's row removed, Tyler's restored with its original id. The
 * run counts and logs the correction; a further run moves nothing; QA goes from fail to warn (Zay,
 * no terms).
 */
import { legislators, seedAll, votePositions, votes } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { createCapturingLogger } from '../../federal/senate/testing/database-fixtures.js';
import { collectQaReport } from '../../qa/collect-qa-report.js';
import type { QaReport } from '../../qa/qa-report.js';
import type { OpenStatesBillDto } from '../client/dtos.js';
import { VOTER_CHAMBER_CORRECTED_LOG_MESSAGE } from '../constants.js';
import { createFakeOpenStates } from '../test-support/fake-open-states.js';
import { runHarnessedIngest } from '../test-support/ingest-harness.js';
import {
  RECORDED_BLAKE_JOHNSON_ID,
  RECORDED_FORMER_MEMBER_ID,
  RECORDED_TYLER_JOHNSON_ID,
  recordedStoredSenateVoteBill,
  STORED_SENATE_VOTE_KEY,
} from '../test-support/recorded-fixtures.js';

/**
 * The first sync's date fixes the derived term starts: in September 2026 (as on dev) they are the
 * session's start, 2025-11-18, so Tyler is seated on SCR 1's vote date. A first sync after the
 * 2026 election would start every term on 2026-11-04 instead (term-dates.ts).
 */
const START = Date.parse('2026-09-27T22:00:00.000Z');
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const CHECK_ID = 'indiana-voter-chamber-mismatch';

describe('ingest indiana: the chamber rule end to end (M2-14)', () => {
  const database = useTestDatabase();
  let runNumber = 0;

  beforeEach(async () => {
    await seedAll(database.db);
  });

  /** A `--full` (or dry) run serving SCR 1 from the fixture; the full recorded roster, Zay by id. */
  function run(
    flags: Readonly<Record<string, unknown>>,
    edit: (bill: OpenStatesBillDto) => OpenStatesBillDto = (bill) => bill,
  ) {
    runNumber += 1;
    const capturing = createCapturingLogger();
    const bill = edit(recordedStoredSenateVoteBill().bill);
    return runHarnessedIngest(database.db, {
      now: new Date(START + runNumber * 60_000).toISOString(),
      flags,
      logger: capturing.logger,
      openStates: (meter) =>
        createFakeOpenStates(meter, {
          bills: (query) => (query.kind === 'session' ? [[bill]] : [[]]),
        }).client,
    }).then((harnessed) => ({
      counts: harnessed.report.bills.counts,
      status: harnessed.report.bills.status,
      corrections: capturing
        .records()
        .filter((record) => record.msg === VOTER_CHAMBER_CORRECTED_LOG_MESSAGE),
    }));
  }

  async function legislatorIdOf(sourceId: string): Promise<string> {
    const [row] = await database.db
      .select({ id: legislators.id })
      .from(legislators)
      .where(eq(legislators.sourceId, sourceId));
    if (row === undefined) {
      throw new Error(`no legislator ${sourceId}`);
    }
    return row.id;
  }

  /** Every "Johnson" row of the vote, live or removed, by voter key (Tyler's id sorts first). */
  async function johnsonRows() {
    return database.db
      .select({
        id: votePositions.id,
        voterKey: votePositions.voterKey,
        legislatorId: votePositions.legislatorId,
        live: isNull(votePositions.removedAt),
      })
      .from(votePositions)
      .innerJoin(votes, eq(votes.id, votePositions.voteId))
      .where(
        and(eq(votes.sourceId, STORED_SENATE_VOTE_KEY), eq(votePositions.voterName, 'Johnson')),
      )
      .orderBy(asc(votePositions.voterKey));
  }

  async function positionDigest(): Promise<string> {
    const rows = await database.db
      .select({
        id: votePositions.id,
        voterKey: votePositions.voterKey,
        legislatorId: votePositions.legislatorId,
        removedAt: votePositions.removedAt,
      })
      .from(votePositions)
      .orderBy(asc(votePositions.id));
    return JSON.stringify(rows);
  }

  async function qa(): Promise<QaReport> {
    return collectQaReport({ db: database.db, clock: { now: () => START + 3_600_000 } });
  }

  function checkOf(report: QaReport) {
    return report.checks.find((check) => check.id === CHECK_ID);
  }

  /**
   * Today's dev state (R§3): Tyler's row removed, a live row keyed by Blake's id credited to Blake.
   * Written directly, since the fixed resolver cannot produce it.
   */
  async function simulateWrongAttribution(): Promise<void> {
    const [tylerRow] = await johnsonRows();
    if (tylerRow === undefined) {
      throw new Error('the first run wrote the "Johnson" position');
    }
    const [stored] = await database.db
      .select({
        voteId: votePositions.voteId,
        option: votePositions.option,
        rawOption: votePositions.rawOption,
      })
      .from(votePositions)
      .where(eq(votePositions.id, tylerRow.id));
    if (stored === undefined) {
      throw new Error('Tyler row exists');
    }
    await database.db
      .update(votePositions)
      .set({ removedAt: new Date(START) })
      .where(eq(votePositions.id, tylerRow.id));
    await database.db.insert(votePositions).values({
      voteId: stored.voteId,
      legislatorId: await legislatorIdOf(RECORDED_BLAKE_JOHNSON_ID),
      voterKey: RECORDED_BLAKE_JOHNSON_ID,
      voterName: 'Johnson',
      option: stored.option,
      rawOption: stored.rawOption,
    });
  }

  it('credits Tyler, repairs the dev state by set replacement, counts and logs it, then is a no-op', async () => {
    // Run 1: fresh database. The rule credits "Johnson" to Tyler; Zay is hydrated and re-resolved.
    const first = await run({ full: true });
    expect(first.status).toBe('succeeded');
    expect(first.counts).toMatchObject({
      positionsChamberCorrected: 1,
      positionsChamberUnattributed: 0,
      positionsUnresolved: 0,
    });
    const tylerId = await legislatorIdOf(RECORDED_TYLER_JOHNSON_ID);
    const [tylerRow] = await johnsonRows();
    expect(tylerRow).toMatchObject({
      voterKey: RECORDED_TYLER_JOHNSON_ID,
      legislatorId: tylerId,
      live: true,
    });
    expect(checkOf(await qa())).toMatchObject({ status: 'warn' });

    // Today's dev state, and QA fails on it.
    await simulateWrongAttribution();
    const before = await qa();
    expect(checkOf(before)?.status).toBe('fail');
    expect(before.voterChamberMismatches).toEqual([
      {
        session: '2026',
        chamber: 'senate',
        voterName: 'Johnson',
        legislatorSlug: 'blake-johnson',
        legislatorName: 'Blake Johnson',
        kind: 'not-seated',
        positions: 1,
        votes: 1,
      },
      {
        session: '2026',
        chamber: 'senate',
        voterName: 'Zay',
        legislatorSlug: 'andy-zay',
        legislatorName: 'Andy Zay',
        kind: 'no-terms',
        positions: 1,
        votes: 1,
      },
    ]);

    // Run 2: the --full re-run moves the rows: Blake's removed, Tyler's restored in place.
    const repair = await run({ full: true });
    expect(repair.counts).toMatchObject({
      positionsChamberCorrected: 1,
      positionsChamberUnattributed: 0,
      removed: 1,
      restored: 1,
      positionsUnresolved: 0,
    });
    const rows = await johnsonRows();
    expect(rows).toEqual([
      { id: tylerRow?.id, voterKey: RECORDED_TYLER_JOHNSON_ID, legislatorId: tylerId, live: true },
      {
        id: expect.any(String),
        voterKey: RECORDED_BLAKE_JOHNSON_ID,
        legislatorId: await legislatorIdOf(RECORDED_BLAKE_JOHNSON_ID),
        live: false,
      },
    ]);
    // M2-17: one line per (printed name, from, to) group per run, with a count and one vote key.
    expect(repair.corrections).toHaveLength(1);
    const [line] = repair.corrections;
    expect(line).toMatchObject({
      level: 40,
      voterName: 'Johnson',
      fromLegislator: 'blake-johnson',
      toLegislator: 'tyler-johnson',
      count: 1,
      exampleVoteKey: STORED_SENATE_VOTE_KEY,
    });
    expect(line).not.toHaveProperty('voteKey');
    expect(line).not.toHaveProperty('votedOn');
    expect(JSON.stringify(line)).not.toMatch(UUID_PATTERN);

    const after = await qa();
    expect(checkOf(after)).toMatchObject({
      status: 'warn',
      observed: "2026 senate 'Zay' → andy-zay (no terms): 1 positions on 1 votes",
    });
    expect(after.voterChamberMismatches.map((entry) => entry.kind)).toEqual(['no-terms']);
    expect(
      after.voterChamberMismatches.some((entry) => entry.legislatorSlug === 'blake-johnson'),
    ).toBe(false);

    // Run 3: nothing moves; the mapping-level count is re-reported while upstream stays wrong.
    const digestBefore = await positionDigest();
    const third = await run({ full: true });
    expect(third.counts).toMatchObject({
      positionsChamberCorrected: 1,
      positionsChamberUnattributed: 0,
      removed: 0,
      restored: 0,
    });
    expect(await positionDigest()).toBe(digestBefore);

    // A dry run reports the correction and writes nothing.
    const dry = await run({ full: true, dryRun: true });
    expect(dry.counts).toMatchObject({ positionsChamberCorrected: 1 });
    expect(dry.corrections).toHaveLength(1);
    expect(dry.corrections[0]).toMatchObject({ voterName: 'Johnson', count: 1 });
    expect(await positionDigest()).toBe(digestBefore);
  });

  it('keeps Zay (hydrated, no terms) on his upstream id', async () => {
    await run({ full: true });
    const [zay] = await database.db
      .select({ legislatorId: votePositions.legislatorId })
      .from(votePositions)
      .where(eq(votePositions.voterKey, RECORDED_FORMER_MEMBER_ID));
    expect(zay?.legislatorId).toBe(await legislatorIdOf(RECORDED_FORMER_MEMBER_ID));
  });

  it('a correction that collides keys the rejected-id row by name, and a re-run moves nothing', async () => {
    // Synthetic: upstream also prints the senator as "Johnson, T" with his own id on SCR 1's roll
    // call, so the corrected "Johnson" collides with it ('duplicate-legislator').
    const withTylerAlsoPrinted = (bill: OpenStatesBillDto): OpenStatesBillDto => ({
      ...bill,
      votes: bill.votes.map((vote) => {
        const johnson = vote.votes.find((position) => position.voter_name === 'Johnson');
        return johnson === undefined
          ? vote
          : {
              ...vote,
              votes: [
                ...vote.votes,
                {
                  ...johnson,
                  id: `${johnson.id}-t`,
                  voter_name: 'Johnson, T',
                  voter: {
                    id: RECORDED_TYLER_JOHNSON_ID,
                    name: 'Tyler Johnson',
                    party: 'Republican',
                  },
                },
              ],
            };
      }),
    });
    await run({ full: true }, withTylerAlsoPrinted);
    const keys = async () =>
      (
        await database.db
          .select({
            voterKey: votePositions.voterKey,
            legislatorId: votePositions.legislatorId,
            live: isNull(votePositions.removedAt),
          })
          .from(votePositions)
          .innerJoin(votes, eq(votes.id, votePositions.voteId))
          .where(
            and(
              eq(votes.sourceId, STORED_SENATE_VOTE_KEY),
              inArray(votePositions.voterName, ['Johnson', 'Johnson, T']),
            ),
          )
          .orderBy(asc(votePositions.voterKey))
      ).map((row) => ({ ...row }));
    const first = await keys();
    expect(first).toEqual([
      { voterKey: 'name:johnson', legislatorId: null, live: true },
      { voterKey: RECORDED_TYLER_JOHNSON_ID, legislatorId: null, live: true },
    ]);
    const digest = await positionDigest();
    const again = await run({ full: true }, withTylerAlsoPrinted);
    expect(again.counts).toMatchObject({ removed: 0, restored: 0 });
    expect(await positionDigest()).toBe(digest);
  });
});

describe('ingest indiana: chamber corrections are logged once per group per run (M2-17)', () => {
  const database = useTestDatabase();
  let runNumber = 0;

  beforeEach(async () => {
    await seedAll(database.db);
  });

  /** SCR 1's bill under another id, identifier and roll call (so another vote key). */
  function copyOfScr1(input: {
    readonly idSuffix: string;
    readonly identifier: string;
    readonly rollCallPdf: string;
    readonly editPositions?: (
      positions: OpenStatesBillDto['votes'][number]['votes'],
    ) => OpenStatesBillDto['votes'][number]['votes'];
  }): OpenStatesBillDto {
    const { bill } = recordedStoredSenateVoteBill();
    const edit = input.editPositions ?? ((positions) => positions);
    return {
      ...bill,
      id: `${bill.id.slice(0, -input.idSuffix.length)}${input.idSuffix}`,
      identifier: input.identifier,
      votes: bill.votes.map((vote) => ({
        ...vote,
        id: `${vote.id.slice(0, -input.idSuffix.length)}${input.idSuffix}`,
        sources: [{ url: input.rollCallPdf, note: '' }],
        votes: edit(vote.votes),
      })),
    };
  }

  /** Synthetic: upstream also puts Blake Johnson's House id on the Senate "Bassler". */
  const withBasslerMisattributed = (
    positions: OpenStatesBillDto['votes'][number]['votes'],
  ): OpenStatesBillDto['votes'][number]['votes'] => {
    const johnson = positions.find((position) => position.voter_name === 'Johnson');
    return positions.map((position) =>
      position.voter_name === 'Bassler' && johnson !== undefined
        ? { ...position, voter: johnson.voter }
        : position,
    );
  };

  const SCR_2 = copyOfScr1({
    idSuffix: 'b2',
    identifier: 'SCR 2',
    rollCallPdf:
      'https://iga.in.gov/pdf-documents/124/2026/senate/resolutions/SC0002/rollcalls/SC0002.3_S.pdf',
    editPositions: withBasslerMisattributed,
  });
  /** Repeats SCR 1's roll call key: a load conflict once SCR 1 is loaded, so it is not loaded. */
  const SCR_3_CONFLICTING = copyOfScr1({
    idSuffix: 'c3',
    identifier: 'SCR 3',
    rollCallPdf:
      'https://iga.in.gov/pdf-documents/124/2026/senate/resolutions/SC0001/rollcalls/SC0001.2_S.pdf',
  });

  async function run(input: {
    readonly flags: Readonly<Record<string, unknown>>;
    readonly pages: readonly (readonly OpenStatesBillDto[])[];
    /** Throws after serving this many bill pages. */
    readonly failAfterPages?: number;
  }) {
    runNumber += 1;
    const capturing = createCapturingLogger();
    const outcome = await runHarnessedIngest(database.db, {
      now: new Date(START + runNumber * 60_000).toISOString(),
      flags: input.flags,
      logger: capturing.logger,
      openStates: (meter) => {
        const fake = createFakeOpenStates(meter, {
          bills: (query) => (query.kind === 'session' ? input.pages : [[]]),
        }).client;
        const failAfterPages = input.failAfterPages;
        if (failAfterPages === undefined) {
          return fake;
        }
        return {
          ...fake,
          listBills: async function* (query) {
            let served = 0;
            for await (const page of fake.listBills(query)) {
              if (served === failAfterPages) {
                throw new Error('synthetic network failure after some bills loaded');
              }
              served += 1;
              yield page;
            }
          },
        };
      },
    }).then(
      (harnessed) => ({ ok: true as const, counts: harnessed.report.bills.counts }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    return {
      outcome,
      corrections: capturing
        .records()
        .filter((record) => record.msg === VOTER_CHAMBER_CORRECTED_LOG_MESSAGE),
    };
  }

  it('one line per (name, from, to) across bills, with the count; a failing bill contributes nothing', async () => {
    const result = await run({
      flags: { full: true },
      pages: [[recordedStoredSenateVoteBill().bill, SCR_2, SCR_3_CONFLICTING]],
    });
    expect(result.outcome.ok).toBe(true);
    if (!result.outcome.ok) {
      return;
    }
    // Johnson twice (SCR 1 and 2, not the conflicting SCR 3), Bassler once.
    expect(result.outcome.counts).toMatchObject({
      positionsChamberCorrected: 3,
      positionsChamberUnattributed: 0,
      failed: 1,
    });
    expect(result.corrections).toEqual([
      expect.objectContaining({
        level: 40,
        voterName: 'Bassler',
        fromLegislator: 'blake-johnson',
        toLegislator: 'eric-bassler',
        count: 1,
        exampleVoteKey: 'in:2026:senate:rc:3',
      }),
      expect.objectContaining({
        level: 40,
        voterName: 'Johnson',
        fromLegislator: 'blake-johnson',
        toLegislator: 'tyler-johnson',
        count: 2,
        exampleVoteKey: STORED_SENATE_VOTE_KEY,
      }),
    ]);
    for (const line of result.corrections) {
      expect(Object.keys(line)).not.toContain('voteKey');
      expect(JSON.stringify(line)).not.toMatch(UUID_PATTERN);
    }
  });

  it('a dry run logs the same grouped lines and writes nothing', async () => {
    const storedVoteIds = async () =>
      (await database.db.select({ id: votes.id }).from(votes).orderBy(asc(votes.id))).map(
        (row) => row.id,
      );
    const before = await storedVoteIds();
    const result = await run({
      flags: { full: true, dryRun: true },
      pages: [[recordedStoredSenateVoteBill().bill, SCR_2]],
    });
    expect(result.outcome.ok).toBe(true);
    expect(result.corrections.map((line) => [line['voterName'], line['count']])).toEqual([
      ['Bassler', 1],
      ['Johnson', 2],
    ]);
    expect(await storedVoteIds()).toEqual(before);
  });

  it('an error after some bills loaded still flushes the groups once, then propagates', async () => {
    const result = await run({
      flags: { full: true },
      pages: [[recordedStoredSenateVoteBill().bill], [SCR_2]],
      failAfterPages: 1,
    });
    expect(result.outcome.ok).toBe(false);
    // Only SCR 1 (page 1) was loaded: one Johnson line, counted once, and no Bassler line.
    expect(result.corrections).toHaveLength(1);
    expect(result.corrections[0]).toMatchObject({
      voterName: 'Johnson',
      fromLegislator: 'blake-johnson',
      toLegislator: 'tyler-johnson',
      count: 1,
    });
  });
});
