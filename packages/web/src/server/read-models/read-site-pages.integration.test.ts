/**
 * The enumeration contract (design §6, §10.1): readSitePages returns exactly every legislator, bill
 * and live vote; every link a view makes resolves to a view of the same SitePages; the statements are
 * the same 12 selects in one repeatable-read, read-only transaction whatever the data size; and the
 * read-only web role's grants suffice.
 */
import {
  bills,
  createDatabase,
  type DatabaseExecutor,
  legislators,
  notRemoved,
  seedAll,
  votes,
} from '@just-us/db';
import {
  createRecordingDatabase,
  findSessionId,
  insertTestBill,
  resolveTestDatabaseConnectionString,
  useTestDatabase,
} from '@just-us/db/testing';
import { count } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  insertReadModelScenario,
  SCENARIO_LEGISLATOR_SLUGS,
} from '../../testing/read-model-scenario.js';
import {
  createTestWebLoginRole,
  dropTestWebLoginRole,
  READ_MODEL_TEST_WEB_LOGIN_ROLE,
} from '../../testing/web-login-role-for-tests.js';
import { assertReadOnlyRole } from '../read-only-role.js';
import { billPath, legislatorPath, votePath } from '../site-routes.js';
import { LEGISLATOR_PAGE_LIMITS } from './legislator-page-limits.js';
import { readSitePages, type SitePages } from './read-site-pages.js';

/** begin + 4 legislator + 6 bill + 2 vote selects + commit. */
const SITE_READ_STATEMENT_COUNT = 14;
const EXTRA_BILL_COUNT = 35;

async function countRows(executor: DatabaseExecutor) {
  const [legislatorRows] = await executor.select({ rows: count() }).from(legislators);
  const [billRows] = await executor.select({ rows: count() }).from(bills);
  const [voteRows] = await executor.select({ rows: count() }).from(votes).where(notRemoved(votes));
  return { legislators: legislatorRows?.rows, bills: billRows?.rows, votes: voteRows?.rows };
}

/** Every internal path any view links to, with where it came from. */
function collectLinkedPaths(
  pages: SitePages,
): readonly { readonly path: string; readonly from: string }[] {
  const links: { path: string; from: string }[] = [];
  for (const legislator of pages.legislators) {
    const from = `legislator ${legislator.slug}`;
    for (const group of legislator.sponsorships) {
      for (const bill of group.recent) {
        links.push({ path: billPath(bill.billRouteKey), from });
      }
    }
    for (const vote of legislator.recentVotes) {
      links.push({ path: votePath(vote.voteRouteKey), from });
      if (vote.bill !== null) {
        links.push({ path: billPath(vote.bill.routeKey), from });
      }
    }
  }
  for (const bill of pages.bills) {
    const from = `bill ${bill.slug}`;
    if (bill.federalSponsor?.legislatorSlug != null) {
      links.push({ path: legislatorPath(bill.federalSponsor.legislatorSlug), from });
    }
    for (const sponsorship of bill.sponsorships) {
      if (sponsorship.legislator !== null) {
        links.push({ path: legislatorPath(sponsorship.legislator.slug), from });
      }
    }
    for (const rollCall of bill.rollCalls) {
      links.push({ path: votePath(rollCall.voteRouteKey), from });
    }
  }
  for (const vote of pages.votes) {
    const from = `vote ${vote.source} ${vote.routeKey.sourceId}`;
    if (vote.bill !== null) {
      links.push({ path: billPath(vote.bill.routeKey), from });
    }
    for (const position of vote.positions) {
      if (position.legislator !== null) {
        links.push({ path: legislatorPath(position.legislator.slug), from });
      }
    }
  }
  return links;
}

const testDatabase = useTestDatabase();

afterAll(async () => {
  await dropTestWebLoginRole(testDatabase.pool, READ_MODEL_TEST_WEB_LOGIN_ROLE);
});

describe('readSitePages', () => {
  beforeEach(async () => {
    await seedAll(testDatabase.db);
    await insertReadModelScenario(testDatabase.db);
  });

  it('enumerates every legislator, every bill and every live vote', async () => {
    const pages = await readSitePages(testDatabase.db, LEGISLATOR_PAGE_LIMITS);
    expect({
      legislators: pages.legislators.length,
      bills: pages.bills.length,
      votes: pages.votes.length,
    }).toEqual(await countRows(testDatabase.db));
    // One page per scenario legislator (M2-23 added the CD-04 member).
    expect(pages.legislators.length).toBe(Object.keys(SCENARIO_LEGISLATOR_SLUGS).length);
    expect(pages.votes.length).toBe(3);
  });

  it('is link-closed: every linked legislator, bill and vote has a view in the same SitePages', async () => {
    const pages = await readSitePages(testDatabase.db, LEGISLATOR_PAGE_LIMITS);
    const emitted = new Set<string>([
      ...pages.legislators.map((view) => legislatorPath(view.slug)),
      ...pages.bills.map((view) => billPath(view.routeKey)),
      ...pages.votes.map((view) => votePath(view.routeKey)),
    ]);
    const links = collectLinkedPaths(pages);
    expect(links.length).toBeGreaterThan(20);
    expect(links.filter((link) => !emitted.has(link.path))).toEqual([]);
  });

  it('sends the same 12 selects in one repeatable-read, read-only transaction for 6 bills or 41', async () => {
    const recording = createRecordingDatabase(testDatabase.pool);
    await readSitePages(recording.db, LEGISLATOR_PAGE_LIMITS);
    const small = recording.statements();

    const sessionId = await findSessionId(testDatabase.db, 'federal', '119');
    for (let number = 1000; number < 1000 + EXTRA_BILL_COUNT; number += 1) {
      await insertTestBill(testDatabase.db, {
        sessionId,
        level: 'state',
        chamber: 'house',
        billType: 'hb',
        number,
        identifier: `HB ${number}`,
        slug: `hb-${number}-extra`,
        title: `Extra bill ${number}`,
      });
    }
    recording.clear();
    const pages = await readSitePages(recording.db, LEGISLATOR_PAGE_LIMITS);
    expect(pages.bills).toHaveLength(6 + EXTRA_BILL_COUNT);
    const large = recording.statements();

    expect(large).toEqual(small);
    expect(large).toHaveLength(SITE_READ_STATEMENT_COUNT);
    expect(large[0]).toMatch(/^begin isolation level repeatable read read only$/i);
    expect(large.at(-1)).toMatch(/^commit$/i);
    expect(large.slice(1, -1).every((statement) => /^select /i.test(statement))).toBe(true);
  });

  it('runs as the read-only web login role, whose grants suffice', async () => {
    const connectionString = await createTestWebLoginRole(
      testDatabase.pool,
      resolveTestDatabaseConnectionString(),
      READ_MODEL_TEST_WEB_LOGIN_ROLE,
    );
    const reader = createDatabase({ connectionString, maxConnections: 2 });
    try {
      await assertReadOnlyRole(reader.db);
      const asReader = await readSitePages(reader.db, LEGISLATOR_PAGE_LIMITS);
      expect(asReader).toEqual(await readSitePages(testDatabase.db, LEGISLATOR_PAGE_LIMITS));
    } finally {
      await reader.close();
    }
  });

  it('is deterministic: two reads of the same data are equal', async () => {
    const first = await readSitePages(testDatabase.db, LEGISLATOR_PAGE_LIMITS);
    const second = await readSitePages(testDatabase.db, LEGISLATOR_PAGE_LIMITS);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });
});

describe('readSitePages on an empty database', () => {
  it('returns three empty lists', async () => {
    expect(await readSitePages(testDatabase.db, LEGISLATOR_PAGE_LIMITS)).toEqual({
      legislators: [],
      bills: [],
      votes: [],
    });
  });
});
