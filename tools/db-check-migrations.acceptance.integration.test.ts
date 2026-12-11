/**
 * M1-09 A13 (acceptance, tester): `just db-check-migrations` through the real `just`. The schema in
 * `src/schema` cannot be edited from a test, so each divergence is simulated from the other side:
 * a copy of the committed migrations whose latest snapshot is altered so that the live schema differs
 * from it, passed as `--set drizzle_migrations <copy>`. Every case also proves the recipe's hygiene:
 * no scratch copy (`packages/db/.drizzle-check-*`) and no `mktemp` file is left (TMPDIR is private to
 * each run), and neither the committed `drizzle/` nor the copy under test is modified.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const DB_PACKAGE = join(REPO_ROOT, 'packages', 'db');
const COMMITTED = join(DB_PACKAGE, 'drizzle');
const TIMEOUT_MS = 120_000;
const SCRATCH_PREFIX = '.drizzle-check-';
/** How long a scratch directory seen after a run may linger because another run of the recipe owns it. */
const FOREIGN_SCRATCH_GRACE_MS = 60_000;

interface JustRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface Snapshot {
  tables: Record<
    string,
    {
      columns: Record<string, unknown>;
      indexes: Record<string, unknown>;
    }
  >;
  enums: Record<string, { name: string; schema: string; values: string[] }>;
}

async function listScratchCopies(): Promise<ReadonlyArray<string>> {
  return (await readdir(DB_PACKAGE)).filter((name) => name.startsWith(SCRATCH_PREFIX));
}

/** A digest of every file path and content under `directory`. */
async function digestDirectory(directory: string): Promise<string> {
  const hash = createHash('sha256');
  const entries = (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .toSorted();
  for (const path of entries) {
    hash.update(path.slice(directory.length));
    hash.update(await readFile(path));
  }
  return hash.digest('hex');
}

async function justWithPrivateTemp(argv: ReadonlyArray<string>): Promise<{
  readonly run: JustRun;
  readonly leftoverTempEntries: ReadonlyArray<string>;
}> {
  const privateTemp = await mkdtemp(join(tmpdir(), 'm1-09-tmpdir-'));
  try {
    let run: JustRun;
    try {
      const { stdout, stderr } = await execFileAsync('just', [...argv], {
        cwd: REPO_ROOT,
        timeout: TIMEOUT_MS,
        env: { ...process.env, TMPDIR: privateTemp },
      });
      run = { code: 0, stdout, stderr };
    } catch (error) {
      const failed = error as { code: number; stdout: string; stderr: string };
      run = { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
    }
    // Node's and tsx's own caches live in TMPDIR too; they are the tooling's, not the recipe's.
    const entries = (await readdir(privateTemp)).filter(
      (name) => name !== 'node-compile-cache' && !name.startsWith('tsx-'),
    );
    return { run, leftoverTempEntries: entries };
  } finally {
    await rm(privateTemp, { recursive: true, force: true });
  }
}

/**
 * Scratch copies that appeared during this run and are still there after the grace period. A copy
 * owned by another concurrent run of the recipe (another test file) disappears by itself; a leaked
 * one never does.
 */
async function leakedScratchCopies(before: ReadonlyArray<string>): Promise<ReadonlyArray<string>> {
  const deadline = Date.now() + FOREIGN_SCRATCH_GRACE_MS;
  let leaked: ReadonlyArray<string> = [];
  do {
    leaked = (await listScratchCopies()).filter((name) => !before.includes(name));
    if (leaked.length === 0) {
      return leaked;
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  } while (Date.now() < deadline);
  return leaked;
}

/** The number drizzle-kit gives the next migration: the committed journal's latest idx + 1. */
async function nextMigrationPrefix(): Promise<string> {
  const journal = JSON.parse(await readFile(join(COMMITTED, 'meta', '_journal.json'), 'utf8')) as {
    entries: Array<{ idx: number }>;
  };
  const latest = journal.entries.at(-1);
  if (latest === undefined) {
    throw new Error('the committed journal has no entries');
  }
  return String(latest.idx + 1).padStart(4, '0');
}

async function alteredCopy(alter: (snapshot: Snapshot) => void): Promise<string> {
  const copy = await mkdtemp(join(tmpdir(), 'm1-09-drizzle-copy-'));
  await cp(COMMITTED, copy, { recursive: true });
  const journal = JSON.parse(await readFile(join(copy, 'meta', '_journal.json'), 'utf8')) as {
    entries: Array<{ idx: number }>;
  };
  const latest = journal.entries.at(-1);
  if (latest === undefined) {
    throw new Error('the committed journal has no entries');
  }
  const snapshotPath = join(copy, 'meta', `${String(latest.idx).padStart(4, '0')}_snapshot.json`);
  const snapshot = JSON.parse(await readFile(snapshotPath, 'utf8')) as Snapshot;
  alter(snapshot);
  await writeFile(snapshotPath, JSON.stringify(snapshot, null, 2));
  return copy;
}

describe('just db-check-migrations (A13)', () => {
  const copies: string[] = [];
  let committedDigest = '';

  beforeAll(async () => {
    committedDigest = await digestDirectory(COMMITTED);
  });

  afterAll(async () => {
    await Promise.all(copies.map((copy) => rm(copy, { recursive: true, force: true })));
  });

  it(
    'passes on the unchanged schema, leaves no scratch copy or temp file, and does not touch drizzle/',
    async () => {
      const before = await listScratchCopies();

      const { run, leftoverTempEntries } = await justWithPrivateTemp(['db-check-migrations']);

      expect(run.code, run.stderr).toBe(0);
      expect(leftoverTempEntries).toEqual([]);
      expect(await leakedScratchCopies(before)).toEqual([]);
      expect(await digestDirectory(COMMITTED)).toBe(committedDigest);
    },
    TIMEOUT_MS,
  );

  describe.each([
    [
      'an added column',
      (snapshot: Snapshot) => {
        // The live schema has bills.title; the snapshot does not.
        Reflect.deleteProperty(snapshot.tables['public.bills']?.columns ?? {}, 'title');
      },
    ],
    [
      'an added index',
      (snapshot: Snapshot) => {
        // The live schema has bills_source_updated_idx; the snapshot does not.
        Reflect.deleteProperty(
          snapshot.tables['public.bills']?.indexes ?? {},
          'bills_source_updated_idx',
        );
      },
    ],
    [
      'a dropped index',
      (snapshot: Snapshot) => {
        // The snapshot has an index the live schema no longer declares.
        const bills = snapshot.tables['public.bills'];
        if (bills === undefined) {
          throw new Error('bills missing from the snapshot');
        }
        Object.assign(bills.indexes, {
          bills_phantom_dropped_idx: {
            name: 'bills_phantom_dropped_idx',
            columns: [{ expression: 'slug', isExpression: false, asc: true, nulls: 'last' }],
            isUnique: false,
            concurrently: false,
            method: 'btree',
            with: {},
          },
        });
      },
    ],
    [
      'a dropped column',
      (snapshot: Snapshot) => {
        const bills = snapshot.tables['public.bills'];
        if (bills === undefined) {
          throw new Error('bills missing from the snapshot');
        }
        Object.assign(bills.columns, {
          phantom_dropped_column: {
            name: 'phantom_dropped_column',
            type: 'text',
            primaryKey: false,
            notNull: false,
          },
        });
      },
    ],
    [
      'an enum value added to the schema',
      (snapshot: Snapshot) => {
        const chamber = snapshot.enums['public.chamber'];
        if (chamber === undefined) {
          throw new Error('chamber enum missing from the snapshot');
        }
        chamber.values = chamber.values.filter((value) => value !== 'senate');
      },
    ],
    [
      'an enum value removed from the schema',
      (snapshot: Snapshot) => {
        const chamber = snapshot.enums['public.chamber'];
        if (chamber === undefined) {
          throw new Error('chamber enum missing from the snapshot');
        }
        chamber.values = [...chamber.values, 'joint'];
      },
    ],
    [
      'a changed enum value',
      (snapshot: Snapshot) => {
        const chamber = snapshot.enums['public.chamber'];
        if (chamber === undefined) {
          throw new Error('chamber enum missing from the snapshot');
        }
        chamber.values = chamber.values.map((value) => (value === 'senate' ? 'upper' : value));
      },
    ],
  ])('%s', (_label, alter) => {
    it(
      'fails with exit 1 naming the disagreement, leaves nothing behind, and modifies no migration file',
      async () => {
        const copy = await alteredCopy(alter);
        copies.push(copy);
        const copyDigest = await digestDirectory(copy);
        const before = await listScratchCopies();

        const { run, leftoverTempEntries } = await justWithPrivateTemp([
          '--set',
          'drizzle_migrations',
          copy,
          'db-check-migrations',
        ]);

        expect(run.code).toBe(1);
        expect(run.stderr).toContain('the Drizzle schema and the committed migrations disagree');
        expect(run.stderr).toContain('just db-generate');
        // Failing for the right reason: drizzle-kit ran and would have written files.
        expect(run.stderr).not.toContain('drizzle-kit generate failed');
        // The migration drizzle-kit would add next: one past the committed journal (0004 since M2-11).
        expect(run.stderr).toMatch(new RegExp(`Only in .*${await nextMigrationPrefix()}_`));
        expect(leftoverTempEntries).toEqual([]);
        expect(await leakedScratchCopies(before)).toEqual([]);
        expect(await digestDirectory(copy)).toBe(copyDigest);
        expect(await digestDirectory(COMMITTED)).toBe(committedDigest);
      },
      TIMEOUT_MS,
    );
  });

  it(
    'a migrations folder drizzle-kit cannot read fails (exit 1, saying generate failed) and still cleans up',
    async () => {
      const copy = await mkdtemp(join(tmpdir(), 'm1-09-drizzle-broken-'));
      copies.push(copy);
      await cp(COMMITTED, copy, { recursive: true });
      await writeFile(join(copy, 'meta', '_journal.json'), '{ this is not json');
      const before = await listScratchCopies();

      const { run, leftoverTempEntries } = await justWithPrivateTemp([
        '--set',
        'drizzle_migrations',
        copy,
        'db-check-migrations',
      ]);

      expect(run.code).toBe(1);
      expect(run.stderr).toContain('drizzle-kit generate failed');
      expect(leftoverTempEntries).toEqual([]);
      expect(await leakedScratchCopies(before)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    'a migrations folder that does not exist fails and leaves nothing behind',
    async () => {
      const before = await listScratchCopies();

      const { run, leftoverTempEntries } = await justWithPrivateTemp([
        '--set',
        'drizzle_migrations',
        join(tmpdir(), 'm1-09-no-such-migrations-folder'),
        'db-check-migrations',
      ]);

      expect(run.code).not.toBe(0);
      expect(leftoverTempEntries).toEqual([]);
      expect(await leakedScratchCopies(before)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    'two concurrent runs do not collide and both pass (scratch names are per process)',
    async () => {
      const before = await listScratchCopies();

      const [first, second] = await Promise.all([
        justWithPrivateTemp(['db-check-migrations']),
        justWithPrivateTemp(['db-check-migrations']),
      ]);

      expect(first.run.code, first.run.stderr).toBe(0);
      expect(second.run.code, second.run.stderr).toBe(0);
      expect(await leakedScratchCopies(before)).toEqual([]);
      expect(await digestDirectory(COMMITTED)).toBe(committedDigest);
    },
    TIMEOUT_MS,
  );
});
