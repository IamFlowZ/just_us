/**
 * The web's login role (`justus_web` locally): created or updated from WEB_DATABASE_URL by the
 * database owner, and made a member of the NOLOGIN group role `justus_web_reader` (migration 0003)
 * so it inherits read access and nothing else. No password ever lives in a migration.
 */
import { DatabaseConfigurationError, quotePostgresIdentifier, WEB_READER_ROLE } from '@just-us/db';
import type pg from 'pg';
import { WebRoleScriptInvalidUrlError } from '../src/server/errors.js';

/** Unquoted Postgres identifiers we accept for the login role: lower case, digits, underscores. */
const ROLE_NAME_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

/** SQLSTATE duplicate_object: another process created the role between our check and CREATE. */
const DUPLICATE_OBJECT = '42710';

export interface WebLoginRoleCredentials {
  readonly roleName: string;
  readonly password: string;
}

function urlUser(connectionString: string, label: string): { user: string; password: string } {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new WebRoleScriptInvalidUrlError(`${label} is not a URL`);
  }
  return {
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  };
}

/**
 * Pure: the login role and password named by WEB_DATABASE_URL. Throws
 * WebRoleScriptInvalidUrlError when the user or password is missing, the user is not a plain
 * lower-case identifier, or the user is the owner's (the site must never read as the owner).
 * Messages name the problem, never the password.
 */
export function parseWebLoginRole(
  webConnectionString: string,
  ownerConnectionString: string,
): WebLoginRoleCredentials {
  const web = urlUser(webConnectionString, 'WEB_DATABASE_URL');
  const owner = urlUser(ownerConnectionString, 'DATABASE_URL');
  if (web.user.length === 0) {
    throw new WebRoleScriptInvalidUrlError('it names no user');
  }
  if (web.password.length === 0) {
    throw new WebRoleScriptInvalidUrlError(`it gives no password for ${web.user}`);
  }
  if (!ROLE_NAME_PATTERN.test(web.user)) {
    throw new WebRoleScriptInvalidUrlError(
      `the user must be a lower-case identifier (letters, digits, underscores), got "${web.user}"`,
    );
  }
  if (web.user === owner.user) {
    throw new WebRoleScriptInvalidUrlError(
      `the user "${web.user}" is the owner in DATABASE_URL; the site must read through its own role`,
    );
  }
  return { roleName: web.user, password: web.password };
}

export type WebLoginRoleOutcome = 'created' | 'updated';

async function formatStatement(
  client: pg.ClientBase,
  template: string,
  credentials: WebLoginRoleCredentials,
): Promise<string> {
  // format(%I, %L) quotes on the server, so the password never needs client-side escaping.
  const result = await client.query<{ statement: string }>(
    'select format($1, $2::text, $3::text) as statement',
    [template, credentials.roleName, credentials.password],
  );
  const statement = result.rows[0]?.statement;
  if (statement === undefined) {
    throw new Error('format() returned no row');
  }
  return statement;
}

const ROLE_ATTRIBUTES =
  'LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';

/**
 * Creates the login role, or updates its password and attributes when it exists, then grants it
 * the reader group. Idempotent. Runs as the owner on `client`.
 */
export async function ensureWebLoginRole(
  client: pg.ClientBase,
  credentials: WebLoginRoleCredentials,
): Promise<WebLoginRoleOutcome> {
  const reader = await client.query('select 1 from pg_roles where rolname = $1', [WEB_READER_ROLE]);
  if (reader.rowCount === 0) {
    throw new DatabaseConfigurationError(
      `The group role ${WEB_READER_ROLE} does not exist yet; run \`just db-migrate\` first (migration 0003 creates it).`,
    );
  }
  const alter = async (): Promise<void> => {
    await client.query(
      await formatStatement(
        client,
        `ALTER ROLE %I WITH ${ROLE_ATTRIBUTES} PASSWORD %L`,
        credentials,
      ),
    );
  };
  const existing = await client.query('select 1 from pg_roles where rolname = $1', [
    credentials.roleName,
  ]);
  let outcome: WebLoginRoleOutcome;
  if ((existing.rowCount ?? 0) > 0) {
    await alter();
    outcome = 'updated';
  } else {
    try {
      await client.query(
        await formatStatement(
          client,
          `CREATE ROLE %I WITH ${ROLE_ATTRIBUTES} PASSWORD %L`,
          credentials,
        ),
      );
      outcome = 'created';
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === DUPLICATE_OBJECT)) {
        throw error;
      }
      await alter();
      outcome = 'updated';
    }
  }
  await client.query(
    `GRANT ${quotePostgresIdentifier(WEB_READER_ROLE)} TO ${quotePostgresIdentifier(credentials.roleName)}`,
  );
  return outcome;
}
