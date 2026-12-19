/**
 * `just web-enumeration`: the evidence for M2-05's enumeration AC. Runs readSitePages against
 * WEB_DATABASE_URL through createBuildDatabase (so the read-only role is asserted), then prints the
 * pages per type, the read time and the heap in use, and checks each page count against the table
 * (`legislators`, `bills`, live `votes`). Exits non-zero on a mismatch.
 */
import { bills, legislators, notRemoved, votes } from '@just-us/db';
import { count } from 'drizzle-orm';
import { createBuildDatabase } from '../src/server/build-database.js';
import { LEGISLATOR_PAGE_LIMITS } from '../src/server/read-models/legislator-page-limits.js';
import { readSitePages } from '../src/server/read-models/read-site-pages.js';
import { loadWebEnvironment } from '../src/server/web-environment.js';
import { runWebScript } from './run-web-script.js';

const BYTES_PER_MEBIBYTE = 1024 * 1024;

/** One page type's enumerated pages against its table's row count. */
interface EnumerationCount {
  readonly pageType: string;
  readonly pages: number;
  readonly rows: number;
}

/** Thrown when a page type's count differs from its table's (the AC fails). */
class EnumerationMismatchError extends Error {}

runWebScript(async () => {
  const database = await createBuildDatabase(loadWebEnvironment());
  const startedAt = performance.now();
  const pages = await readSitePages(database, LEGISLATOR_PAGE_LIMITS);
  const readMillis = Math.round(performance.now() - startedAt);
  const heapUsedMebibytes = Math.round(process.memoryUsage().heapUsed / BYTES_PER_MEBIBYTE);

  const [legislatorRows] = await database.select({ rows: count() }).from(legislators);
  const [billRows] = await database.select({ rows: count() }).from(bills);
  const [voteRows] = await database.select({ rows: count() }).from(votes).where(notRemoved(votes));
  const counts: readonly EnumerationCount[] = [
    { pageType: 'legislator', pages: pages.legislators.length, rows: legislatorRows?.rows ?? -1 },
    { pageType: 'bill', pages: pages.bills.length, rows: billRows?.rows ?? -1 },
    { pageType: 'vote', pages: pages.votes.length, rows: voteRows?.rows ?? -1 },
  ];
  const total = counts.reduce((sum, entry) => sum + entry.pages, 0);
  const lines = [
    ...counts.map(
      (entry) =>
        `${entry.pageType.padEnd(10)} pages ${String(entry.pages).padStart(6)}  rows ${String(entry.rows).padStart(6)}  ${entry.pages === entry.rows ? 'ok' : 'MISMATCH'}`,
    ),
    `total      pages ${String(total).padStart(6)}`,
    `read time  ${readMillis} ms (one repeatable-read snapshot, 12 selects)`,
    `heap used  ${heapUsedMebibytes} MiB after the read`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
  const mismatches = counts.filter((entry) => entry.pages !== entry.rows);
  if (mismatches.length > 0) {
    throw new EnumerationMismatchError(
      `page counts differ from table counts for: ${mismatches.map((entry) => entry.pageType).join(', ')}`,
    );
  }
});
