/**
 * The second pool of the web server: the only one that can write, and only the three subscriber tables
 * (M4-02 §7.2). Used by the Postmark webhook and the subscribe routes, never by the lookup or the build.
 */
import {
  createDatabase,
  type Database,
  type DatabaseExecutor,
  type DatabaseHandle,
  describeConnectionString,
  SUBSCRIBER_WRITER_TABLES,
} from '@just-us/db';
import type { Secret } from '@just-us/shared';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { WebSubscriberDatabaseUnavailableError, WebSubscriberRoleInvalidError } from './errors.js';
import { type RolePrivilegeReport, readRolePrivilegeReport } from './read-only-role.js';
import { attachPoolErrorListener, type PoolErrorListener } from './server-database.js';

export const SUBSCRIBER_DATABASE_MAX_CONNECTIONS = 2;

const WRITER_TABLES: readonly string[] = SUBSCRIBER_WRITER_TABLES;

/** Each is needed on every writer table, and each is checked: one of them does not imply another. */
export const SUBSCRIBER_WRITER_PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE'] as const;

export interface SubscriberWriterReport extends RolePrivilegeReport {
  /** `<privilege> on <table>` for each one the role lacks on a whole writer table. */
  readonly missingPrivileges: readonly string[];
}

const missingPrivilegeRowsSchema = z.array(z.object({ missing: z.string() }));

async function readMissingPrivileges(executor: DatabaseExecutor): Promise<readonly string[]> {
  const result = await executor.execute(sql`
    select p.name || ' on ' || t.name as missing
    from unnest(${sql.param(WRITER_TABLES)}::text[]) with ordinality as t(name, position)
    cross join unnest(${sql.param(SUBSCRIBER_WRITER_PRIVILEGES)}::text[]) with ordinality as p(name, position)
    where not has_table_privilege(format('public.%I', t.name), p.name)
    order by t.position, p.position
  `);
  return missingPrivilegeRowsSchema.parse(result.rows).map((row) => row.missing);
}

/** Pure: one sentence per problem; an empty list means the role is the subscriber writer and no more. */
export function findSubscriberWriterViolations(report: SubscriberWriterReport): readonly string[] {
  const isWriterTable = (table: string): boolean => WRITER_TABLES.includes(table);
  return [
    ...(report.isSuperuser ? [`${report.roleName} is a superuser`] : []),
    ...(report.ownsObjects ? [`${report.roleName} owns database objects`] : []),
    ...report.missingPrivileges.map((missing) => `lacks ${missing}`),
    ...report.writableTables
      .filter((table) => !isWriterTable(table))
      .map((table) => `can write ${table}`),
    ...report.deletableTables.map((table) => `can delete from or truncate ${table}`),
    ...report.writableSequences.map((sequence) => `can advance or set the sequence ${sequence}`),
    ...report.readablePrivateTables
      .filter((table) => !isWriterTable(table))
      .map((table) => `can read the private table ${table}`),
  ];
}

/** Throws WebSubscriberRoleInvalidError unless the current role is exactly the subscriber writer. */
export async function assertSubscriberWriterRole(
  executor: DatabaseExecutor,
): Promise<SubscriberWriterReport> {
  const report: SubscriberWriterReport = {
    ...(await readRolePrivilegeReport(executor)),
    missingPrivileges: await readMissingPrivileges(executor),
  };
  const violations = findSubscriberWriterViolations(report);
  if (violations.length > 0) {
    throw new WebSubscriberRoleInvalidError(report.roleName, violations);
  }
  return report;
}

/**
 * Connects with SUBSCRIBE_DATABASE_URL and asserts the role before anything else runs. Throws
 * WebSubscriberDatabaseUnavailableError or WebSubscriberRoleInvalidError.
 */
export async function createSubscriberDatabase(
  connectionUrl: Secret<string>,
  onPoolError: PoolErrorListener,
): Promise<DatabaseHandle> {
  const connectionString = connectionUrl.reveal();
  const handle = createDatabase({
    connectionString,
    maxConnections: SUBSCRIBER_DATABASE_MAX_CONNECTIONS,
  });
  attachPoolErrorListener(handle.pool, onPoolError);
  try {
    await handle.pool.query('select 1');
  } catch (cause) {
    await handle.close().catch(() => undefined);
    throw new WebSubscriberDatabaseUnavailableError(
      describeConnectionString(connectionString),
      cause,
    );
  }
  try {
    await assertSubscriberWriterRole(handle.db);
  } catch (error) {
    await handle.close();
    throw error;
  }
  return handle;
}

let subscriberDatabase: Promise<Database> | undefined;

/**
 * This server process's writer handle, created on first use. A failed creation is forgotten, so the
 * next request tries again (as in getServerDatabase).
 */
export function getSubscriberDatabase(
  connectionUrl: Secret<string>,
  onPoolError: PoolErrorListener,
): Promise<Database> {
  if (subscriberDatabase === undefined) {
    const created = createSubscriberDatabase(connectionUrl, onPoolError).then(({ db }) => db);
    subscriberDatabase = created;
    created.catch(() => {
      if (subscriberDatabase === created) {
        subscriberDatabase = undefined;
      }
    });
  }
  return subscriberDatabase;
}
