/**
 * M1-08 AC3 (tester): `just qa` as an operator runs it, as a real process through the real recipe
 * (`just qa`, tsx, commander, the database named by DATABASE_URL): exit codes, the `--json` document
 * on stdout alone, the text report's sections, and how the exit code follows the data: warnings
 * exit 0, a failing check exits 3, and a position under a removed vote cannot make a check fail.
 * The database is an isolated copy created for this file; nothing else is touched.
 */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { bills, legislators, seedAll, votePositions, votes } from '@just-us/db';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { populateWorld } from '../qa/testing/acceptance-world.js';

const execFileAsync = promisify(execFile);
const REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url));
const TIMEOUT_MS = 120_000;
const database = useIsolatedTestDatabase();

/** The 19 checks in the order the design lists them (§3.6), plus M2-11's two (§7.1), M2-14's one, M2-18's two and M2-17's one. */
const DESIGN_CHECK_IDS = [
  'latest-runs-succeeded',
  'no-stale-running-runs',
  'failed-items',
  'expired-watermark-holds',
  'indiana-roster',
  'indiana-votes-have-positions',
  'indiana-voters-resolved',
  'indiana-voter-name-concentration',
  'indiana-voter-chamber-mismatch',
  // M2-17.
  'indiana-open-first-term-seating',
  'indiana-sponsors-resolved',
  'indiana-digest-coverage',
  'presiding-officer',
  'indiana-votes-moved',
  'votes-without-bills',
  'federal-delegation',
  'federal-people-resolved',
  'federal-delegation-positions',
  'federal-partial-bills',
  // M2-18 U3.
  'federal-detail-pending',
  'clerk-sourced-votes',
  'house-vote-tallies',
  'identifier-conflicts',
  // M2-18 U1.
  'latest-action-drift',
  'summaries-official-only',
] as const;

interface QaJson {
  readonly schemaVersion: number;
  readonly generatedAt: string;
  readonly checks: readonly {
    readonly id: string;
    readonly status: 'pass' | 'warn' | 'fail';
    readonly observed: string;
    readonly expectation: string;
  }[];
  readonly tables: readonly {
    readonly table: string;
    readonly total: number;
    readonly digest: string;
  }[];
}

interface ProcessResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function justQa(
  args: readonly string[],
  env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: database.connectionString },
): Promise<ProcessResult> {
  try {
    const { stdout, stderr } = await execFileAsync('just', ['qa', ...args], {
      cwd: REPO_ROOT,
      env,
      timeout: TIMEOUT_MS,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && 'stdout' in error) {
      const failed = error as { code: unknown; stdout: unknown; stderr: unknown };
      return {
        code: typeof failed.code === 'number' ? failed.code : -1,
        stdout: String(failed.stdout),
        stderr: String(failed.stderr),
      };
    }
    throw error;
  }
}

function parseReport(stdout: string): QaJson {
  return JSON.parse(stdout) as QaJson;
}

function statusOf(report: QaJson, id: string): string | undefined {
  return report.checks.find((check) => check.id === id)?.status;
}

describe('just qa on an empty, seeded database', () => {
  beforeEach(async () => {
    await seedAll(database.db);
  });

  it(
    'exits 0 with warnings only, and prints one JSON document on stdout',
    async () => {
      const result = await justQa(['--json']);
      expect(result.code).toBe(0);
      const report = parseReport(result.stdout);
      expect(report.schemaVersion).toBe(1);
      expect(new Date(report.generatedAt).toISOString()).toBe(report.generatedAt);
      expect(report.checks.map((check) => check.id)).toEqual([...DESIGN_CHECK_IDS]);
      expect(report.checks.filter((check) => check.status === 'fail')).toEqual([]);
      // No Indiana legislators and no federal delegation yet: warnings, not failures.
      expect(statusOf(report, 'indiana-roster')).toBe('warn');
      expect(statusOf(report, 'federal-delegation')).toBe('warn');
      expect(report.tables.map((table) => table.table)).toContain('ingest_runs');
      // Logs go to stderr, so stdout is the document and nothing else.
      expect(result.stdout.trimEnd().endsWith('}')).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    'the text report has every section the card asks for',
    async () => {
      const result = await justQa([]);
      expect(result.code).toBe(0);
      const text = result.stdout;
      for (const heading of [
        'CHECKS',
        'TABLES',
        'INGEST RUNS',
        'SESSIONS',
        'ROSTER',
        'BILLS',
        'VOTES',
        'UNRESOLVED VOTERS',
        'UNRESOLVED SPONSORS',
        'PRESIDING OFFICER',
        'OPEN FIRST TERM',
        'REMOVALS',
        'IDENTITY',
      ]) {
        expect(text, heading).toMatch(new RegExp(`^${heading}$`, 'm'));
      }
      // Per-table counts: live and removed, with the re-key note; bills without versions and partial
      // bills; watermarks and the latest source update seen.
      expect(text).toMatch(/table\s+total\s+live\s+removed\s+hidden\s+digest/);
      expect(text).toContain('one-time re-keys');
      expect(text).toMatch(/partial\s+no live version/);
      for (const id of DESIGN_CHECK_IDS) {
        expect(text, id).toContain(id);
      }
    },
    TIMEOUT_MS,
  );

  it(
    'exits 2 on an unknown option, an extra argument, and a missing DATABASE_URL',
    async () => {
      const unknownOption = await justQa(['--scope', 'indiana']);
      expect(unknownOption.code).toBe(2);
      expect(unknownOption.stdout).toBe('');
      expect(unknownOption.stderr).toContain('unknown arguments: --scope indiana');
      const extra = await justQa(['two words']);
      expect(extra.code).toBe(2);
      const noDatabase = await justQa([], { ...process.env, DATABASE_URL: '' });
      expect(noDatabase.code).toBe(2);
      expect(noDatabase.stdout).toBe('');
      expect(noDatabase.stderr).toContain('DATABASE_URL');
    },
    TIMEOUT_MS,
  );

  it(
    'exits 1 with "ingest qa failed" when the database cannot be reached',
    async () => {
      const result = await justQa(['--json'], {
        ...process.env,
        DATABASE_URL: 'postgres://justus:justus@127.0.0.1:1/unreachable',
      });
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(/ingest qa failed: /);
    },
    TIMEOUT_MS,
  );
});

describe('just qa on a database the real loaders filled', () => {
  beforeEach(async () => {
    await populateWorld(database.db, database.pool);
  });

  async function indianaHouseVotes(): Promise<readonly string[]> {
    return (
      await database.db
        .select({ id: votes.id })
        .from(votes)
        .where(and(eq(votes.source, 'openstates'), isNull(votes.removedAt)))
    ).map((row) => row.id);
  }

  it(
    'the report is stable across two consecutive runs, and the exit code is 0',
    async () => {
      const first = await justQa(['--json']);
      const second = await justQa(['--json']);
      expect(first.code).toBe(0);
      expect(second.code).toBe(0);
      const strip = (report: QaJson) => ({ ...report, generatedAt: undefined });
      expect(strip(parseReport(second.stdout))).toEqual(strip(parseReport(first.stdout)));
    },
    TIMEOUT_MS,
  );

  it(
    'prints no street address, email address or coordinates (privacy: QA reads public records only)',
    async () => {
      const text = (await justQa([])).stdout;
      const json = (await justQa(['--json'])).stdout;
      const streetAddress =
        /\b\d{1,5}\s+(?:[NSEW]\.?\s+)?[A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+)*\s+(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Court|Ct|Way|Pl|Place)\b\.?/;
      const emailAddress = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
      const coordinates = /-?\d{1,3}\.\d{4,},\s*-?\d{1,3}\.\d{4,}/;
      for (const [label, output] of [
        ['text', text],
        ['json', json],
      ] as const) {
        expect(output, `${label}: street address`).not.toMatch(streetAddress);
        expect(output, `${label}: email address`).not.toMatch(emailAddress);
        expect(output, `${label}: coordinates`).not.toMatch(coordinates);
      }
      // The subscriber tables appear as counts and digests only.
      const report = parseReport(json) as QaJson & {
        readonly tables: readonly { readonly table: string; readonly total: number }[];
      };
      for (const table of ['subscribers', 'subscriber_districts', 'sends', 'magic_link_tokens']) {
        expect(report.tables.find((entry) => entry.table === table)?.total).toBe(0);
      }
    },
    TIMEOUT_MS,
  );

  it(
    'a second legislator credited as "Mr. Speaker" warns (exit 0) and is named in the report',
    async () => {
      const [vote] = await indianaHouseVotes();
      const [position] = await database.db
        .select({ id: votePositions.id, legislatorId: votePositions.legislatorId })
        .from(votePositions)
        .where(eq(votePositions.voteId, vote ?? ''))
        .limit(1);
      const [other] = await database.db
        .select({ id: legislators.id })
        .from(legislators)
        .where(
          and(
            eq(legislators.source, 'openstates'),
            sql`${legislators.id} <> ${position?.legislatorId ?? '00000000-0000-0000-0000-000000000000'}`,
            // A House member: crediting a senator would also fail indiana-voter-chamber-mismatch (M2-14).
            sql`exists (select 1 from terms t where t.legislator_id = ${legislators.id} and t.chamber = 'house' and t.removed_at is null)`,
          ),
        )
        .limit(1);
      // Two positions in two House votes, both printed "Mr. Speaker", credited to two different people.
      const positions = await database.db
        .select({ id: votePositions.id, voteId: votePositions.voteId })
        .from(votePositions)
        .innerJoin(votes, eq(votes.id, votePositions.voteId))
        .where(and(eq(votes.source, 'openstates'), eq(votes.chamber, 'house')))
        .limit(400);
      const byVote = new Map<string, string>();
      for (const row of positions) {
        if (!byVote.has(row.voteId)) {
          byVote.set(row.voteId, row.id);
        }
      }
      const chosen = [...byVote.values()].slice(0, 2);
      expect(chosen).toHaveLength(2);
      await database.db
        .update(votePositions)
        .set({ voterName: 'Mr. Speaker', legislatorId: position?.legislatorId ?? null })
        .where(eq(votePositions.id, chosen[0] ?? ''));
      await database.db
        .update(votePositions)
        .set({ voterName: 'Mr. Speaker', legislatorId: other?.id ?? null })
        .where(eq(votePositions.id, chosen[1] ?? ''));

      const result = await justQa(['--json']);
      expect(result.code).toBe(0);
      const report = parseReport(result.stdout);
      expect(statusOf(report, 'presiding-officer')).toBe('warn');
      const text = (await justQa([])).stdout;
      expect(text).toMatch(
        /PRESIDING OFFICER\n\s+2026 house: \d+ positions?, \d+ unresolved; credited to .+/,
      );
    },
    TIMEOUT_MS,
  );

  it(
    'exits 3 when a check fails, and 0 again once the offending vote is marked removed',
    async () => {
      const liveVotes = await indianaHouseVotes();
      // Leave 1% of every Indiana position unresolved: over the 0.5% bar.
      const indianaPositions = await database.db
        .select({ id: votePositions.id, voteId: votePositions.voteId })
        .from(votePositions)
        .innerJoin(votes, eq(votes.id, votePositions.voteId))
        .where(eq(votes.source, 'openstates'));
      const unresolve = indianaPositions.slice(0, Math.ceil(indianaPositions.length * 0.02));
      expect(unresolve.length).toBeGreaterThan(0);
      await database.db
        .update(votePositions)
        .set({ legislatorId: null })
        .where(
          inArray(
            votePositions.id,
            unresolve.map((row) => row.id),
          ),
        );

      const failing = await justQa(['--json']);
      expect(failing.code).toBe(3);
      const report = parseReport(failing.stdout);
      expect(statusOf(report, 'indiana-voters-resolved')).toBe('fail');
      // The text form shows it too, and still exits 3.
      const text = await justQa([]);
      expect(text.code).toBe(3);
      expect(text.stdout).toMatch(/FAIL\s+indiana-voters-resolved/);

      // Mark every Indiana vote removed: their positions are hidden under removed votes and may not count.
      await database.db
        .update(votes)
        .set({ removedAt: new Date() })
        .where(inArray(votes.id, liveVotes));
      const healed = await justQa(['--json']);
      const healedReport = parseReport(healed.stdout);
      expect(statusOf(healedReport, 'indiana-voters-resolved')).toBe('pass');
      expect(
        healedReport.checks.find((check) => check.id === 'indiana-voters-resolved')?.observed,
      ).toMatch(/^0\.000% \(0 of 0 live positions\)$/);
      expect(healed.code).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    'the name-concentration check flips from pass to fail between 10 and 11 votes',
    async () => {
      const [bill] = await database.db
        .select({ id: bills.id, sessionId: bills.sessionId })
        .from(bills)
        .where(eq(bills.source, 'openstates'))
        .limit(1);
      expect(bill).toBeDefined();
      // Eleven synthetic House roll calls on a real bill, each with one position printed "Walker G"
      // that no legislator is matched to (the shape of the real-data defect the check exists for).
      const inserted = await database.db
        .insert(votes)
        .values(
          Array.from({ length: 11 }, (_, index) => ({
            level: 'state' as const,
            chamber: 'house' as const,
            source: 'openstates' as const,
            sourceId: `in:2026:house:rc:${9_001 + index}`,
            sessionId: bill?.sessionId ?? '',
            billId: bill?.id ?? null,
            votedOn: '2026-02-10',
            question: `Synthetic roll call ${index + 1}`,
            result: 'Passed',
            yesCount: 1,
          })),
        )
        .returning({ id: votes.id });
      const walkerPosition = (voteId: string) => ({
        voteId,
        legislatorId: null,
        voterKey: 'name:walker g',
        voterName: 'Walker G',
        option: 'yes' as const,
        rawOption: 'Yea',
      });
      // Ten of the eleven votes carry the unresolved name.
      await database.db
        .insert(votePositions)
        .values(inserted.slice(0, 10).map((vote) => walkerPosition(vote.id)));
      const ten = await justQa(['--json']);
      const tenCheck = parseReport(ten.stdout).checks.find(
        (check) => check.id === 'indiana-voter-name-concentration',
      );
      expect(tenCheck?.status).toBe('pass');
      expect(tenCheck?.observed).toContain("'Walker G' on 10 votes");

      await database.db.insert(votePositions).values(walkerPosition(inserted[10]?.id ?? ''));
      const eleven = await justQa(['--json']);
      const elevenCheck = parseReport(eleven.stdout).checks.find(
        (check) => check.id === 'indiana-voter-name-concentration',
      );
      expect(elevenCheck?.status).toBe('fail');
      expect(elevenCheck?.observed).toContain("'Walker G'");
      expect(elevenCheck?.observed).toContain('on 11 votes');
      expect(eleven.code).toBe(3);
    },
    TIMEOUT_MS,
  );
});
