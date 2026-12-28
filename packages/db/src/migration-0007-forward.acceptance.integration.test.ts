/** Tester: 0007 applied over a database at 0006 that already holds subscriber rows. */
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { describe, expect, it } from 'vitest';
import { applyMigrations, MIGRATIONS_FOLDER } from './migrations.js';
import { createFreshDatabase } from './testing/fresh-database.js';

const LAST_INDEX_BEFORE = 6;

describe('migration 0007 forward', () => {
  it('keeps existing rows, is idempotent, and adds null columns', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'm4-02-migrations-'));
    const fresh = await createFreshDatabase();
    try {
      await cp(MIGRATIONS_FOLDER, folder, { recursive: true });
      const journalPath = path.join(folder, 'meta', '_journal.json');
      const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
        entries: { idx: number }[];
      };
      journal.entries = journal.entries.filter((entry) => entry.idx <= LAST_INDEX_BEFORE);
      await writeFile(journalPath, JSON.stringify(journal));
      await migrate(fresh.handle.db, { migrationsFolder: folder });
      const { pool } = fresh.handle;
      await pool.query(
        `insert into subscribers (email, unsubscribe_token) values ('resident@example.invalid', 't')`,
      );
      await pool.query(
        `insert into magic_link_tokens (subscriber_id, token_hash, purpose, expires_at)
         select id, 'h', 'manage', now() from subscribers`,
      );
      await applyMigrations(fresh.handle);
      await applyMigrations(fresh.handle);
      const rows = await pool.query(
        `select s.suppression_reason, s.suppressed_at, t.district_ids, t.district_cycle
           from subscribers s join magic_link_tokens t on t.subscriber_id = s.id`,
      );
      expect(rows.rows).toEqual([
        { suppression_reason: null, suppressed_at: null, district_ids: null, district_cycle: null },
      ]);
    } finally {
      await fresh.dispose();
      await rm(folder, { recursive: true, force: true });
    }
  });
});
