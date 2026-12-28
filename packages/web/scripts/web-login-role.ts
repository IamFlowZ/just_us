/**
 * The web's two login roles, created or updated from their URLs by the database owner. Each joins one
 * NOLOGIN group role and inherits that role's rights and nothing else: `justus_web` (WEB_DATABASE_URL)
 * the reader of migration 0004, `justus_subscriber` (SUBSCRIBE_DATABASE_URL) the subscriber writer of
 * migration 0007. No password ever lives in a migration.
 */
import { randomBytes } from 'node:crypto';
import {
  DatabaseConfigurationError,
  quotePostgresIdentifier,
  SUBSCRIBER_WRITER_ROLE,
  WEB_READER_ROLE,
} from '@just-us/db';
import { z } from 'zod';
import { WebRoleScriptInvalidUrlError } from '../src/server/errors.js';
import {
  computeScramSha256Verifier,
  SCRAM_SALT_BYTES,
  WEB_ROLE_PASSWORD_PATTERN,
} from './scram-verifier.js';

/** Unquoted Postgres identifiers we accept for the login role: lower case, digits, underscores. */
const ROLE_NAME_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * SQLSTATEs CREATE ROLE raises when another process created the same role first: duplicate_object
 * once that role is committed, unique_violation when the two creations overlap.
 */
const ROLE_ALREADY_CREATED_CODES: ReadonlySet<string> = new Set(['42710', '23505']);

/** Which of the web's logins a script makes: the group it joins, and where its URL comes from. */
export interface LoginRolePurpose {
  readonly groupRole: string;
  readonly urlVariable: string;
  /** The migration that creates the group role, for the error when it is missing. */
  readonly migration: string;
}

export const WEB_READER_LOGIN: LoginRolePurpose = Object.freeze({
  groupRole: WEB_READER_ROLE,
  urlVariable: 'WEB_DATABASE_URL',
  migration: '0004',
});

export const SUBSCRIBER_WRITER_LOGIN: LoginRolePurpose = Object.freeze({
  groupRole: SUBSCRIBER_WRITER_ROLE,
  urlVariable: 'SUBSCRIBE_DATABASE_URL',
  migration: '0007',
});

/** The group roles a login may join one of. None can be a login itself. */
const GROUP_ROLES: readonly string[] = [WEB_READER_ROLE, SUBSCRIBER_WRITER_ROLE];

export interface WebLoginRoleCredentials {
  readonly roleName: string;
  readonly password: string;
}

function urlUser(
  connectionString: string,
  label: string,
  urlVariable: string,
): { user: string; password: string } {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new WebRoleScriptInvalidUrlError(`${label} is not a URL`, urlVariable);
  }
  return {
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  };
}

/**
 * Pure: the login role and password named by the purpose's URL. Throws WebRoleScriptInvalidUrlError
 * when the user or password is missing, the user is not a plain lower-case identifier, the password
 * is not 12–128 printable ASCII characters (so the client-side SCRAM verifier equals the one Postgres
 * would compute), or the user is the owner's (the site must never connect as the owner).
 * Messages name the problem, never the password.
 */
export function parseLoginRole(
  purpose: LoginRolePurpose,
  connectionString: string,
  ownerConnectionString: string,
): WebLoginRoleCredentials {
  const { urlVariable } = purpose;
  const refuse = (problem: string): never => {
    throw new WebRoleScriptInvalidUrlError(problem, urlVariable);
  };
  const login = urlUser(connectionString, urlVariable, urlVariable);
  const owner = urlUser(ownerConnectionString, 'DATABASE_URL', urlVariable);
  if (login.user.length === 0) {
    return refuse('it names no user');
  }
  if (login.password.length === 0) {
    return refuse(`it gives no password for ${login.user}`);
  }
  if (!ROLE_NAME_PATTERN.test(login.user)) {
    return refuse(
      `the user must be a lower-case identifier (letters, digits, underscores), got "${login.user}"`,
    );
  }
  if (GROUP_ROLES.includes(login.user)) {
    return refuse(
      `the user "${login.user}" is a NOLOGIN group role; the login role must be a different role that joins it`,
    );
  }
  if (login.user === owner.user) {
    return refuse(
      `the user "${login.user}" is the owner in DATABASE_URL; the site must connect through its own role`,
    );
  }
  if (!WEB_ROLE_PASSWORD_PATTERN.test(login.password)) {
    return refuse('the password must be 12–128 printable ASCII characters');
  }
  return { roleName: login.user, password: login.password };
}

/** {@link parseLoginRole} for WEB_DATABASE_URL. */
export function parseWebLoginRole(
  webConnectionString: string,
  ownerConnectionString: string,
): WebLoginRoleCredentials {
  return parseLoginRole(WEB_READER_LOGIN, webConnectionString, ownerConnectionString);
}

export type WebLoginRoleOutcome = 'created' | 'updated';

/**
 * What `ensureLoginRole` needs from a connection: `pg.PoolClient` and `pg.Client` satisfy it.
 * Rows are `unknown` and parsed with zod where they are read.
 */
export interface RoleStatementClient {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{ readonly rows: readonly unknown[]; readonly rowCount: number | null }>;
}

/** The attributes of an existing role that decide whether the script may take it over. */
export interface ExistingRoleState {
  readonly roleName: string;
  readonly isSuperuser: boolean;
  readonly canCreateRoles: boolean;
  readonly canCreateDatabases: boolean;
  readonly canReplicate: boolean;
  readonly bypassesRowSecurity: boolean;
  /** True when the role owns any object (a table, schema, database, …) in any database. */
  readonly ownsObjects: boolean;
}

/**
 * Pure: why an existing role must not become the web login role, or undefined when it may. The
 * script ALTERs the role it is given (attributes and password), so it only takes over a role that
 * is already as weak as the one it would create: never a group role, never a privileged role,
 * never a role that owns anything (altering its password would hand that ownership to the site).
 */
export function findExistingRoleRefusal(state: ExistingRoleState): string | undefined {
  if (GROUP_ROLES.includes(state.roleName)) {
    return `"${state.roleName}" is a NOLOGIN group role, not a login role`;
  }
  const privileges = [
    ...(state.isSuperuser ? ['SUPERUSER'] : []),
    ...(state.canCreateRoles ? ['CREATEROLE'] : []),
    ...(state.canCreateDatabases ? ['CREATEDB'] : []),
    ...(state.canReplicate ? ['REPLICATION'] : []),
    ...(state.bypassesRowSecurity ? ['BYPASSRLS'] : []),
  ];
  if (privileges.length > 0) {
    return `the existing role "${state.roleName}" has ${privileges.join(', ')}; refusing to alter a privileged role`;
  }
  if (state.ownsObjects) {
    return `the existing role "${state.roleName}" owns database objects; refusing to turn it into the site's login`;
  }
  return undefined;
}

const existingRoleRowSchema = z.object({
  rolsuper: z.boolean(),
  rolcreaterole: z.boolean(),
  rolcreatedb: z.boolean(),
  rolreplication: z.boolean(),
  rolbypassrls: z.boolean(),
  owns_objects: z.boolean(),
});

/** The role's state, or undefined when no role has that name. */
async function readExistingRole(
  client: RoleStatementClient,
  roleName: string,
): Promise<ExistingRoleState | undefined> {
  // pg_shdepend records owner ('o') dependencies for objects in every database, shared ones too.
  const result = await client.query(
    `select r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolreplication, r.rolbypassrls,
            exists (
              select 1 from pg_shdepend d
               where d.refclassid = 'pg_authid'::regclass and d.refobjid = r.oid and d.deptype = 'o'
            ) as owns_objects
       from pg_roles r where r.rolname = $1`,
    [roleName],
  );
  if (result.rows.length === 0) {
    return undefined;
  }
  const row = existingRoleRowSchema.parse(result.rows[0]);
  return {
    roleName,
    isSuperuser: row.rolsuper,
    canCreateRoles: row.rolcreaterole,
    canCreateDatabases: row.rolcreatedb,
    canReplicate: row.rolreplication,
    bypassesRowSecurity: row.rolbypassrls,
    ownsObjects: row.owns_objects,
  };
}

const formattedStatementSchema = z.object({ statement: z.string().min(1) });

/** Produces a fresh SCRAM salt; injected so tests can pin it. */
export type SaltGenerator = () => Uint8Array;

const randomSalt: SaltGenerator = () => new Uint8Array(randomBytes(SCRAM_SALT_BYTES));

async function formatStatement(
  client: RoleStatementClient,
  template: string,
  credentials: WebLoginRoleCredentials,
  generateSalt: SaltGenerator,
): Promise<string> {
  // The statement carries a client-computed SCRAM verifier, never the password: Postgres stores an
  // already-encrypted string as-is, so a failed statement can only log the verifier (M2-10).
  const verifier = computeScramSha256Verifier(credentials.password, generateSalt());
  // format(%I, %L) quotes on the server, so nothing needs client-side escaping.
  const result = await client.query('select format($1, $2::text, $3::text) as statement', [
    template,
    credentials.roleName,
    verifier,
  ]);
  return formattedStatementSchema.parse(result.rows[0]).statement;
}

const ROLE_ATTRIBUTES =
  'LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
const CREATE_SAVEPOINT = 'web_login_role_create';

function isRoleAlreadyCreated(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    ROLE_ALREADY_CREATED_CODES.has(error.code)
  );
}

/** Refuses (throws) unless the existing role may be taken over, then ALTERs it. */
async function alterExistingRole(
  client: RoleStatementClient,
  state: ExistingRoleState,
  credentials: WebLoginRoleCredentials,
  generateSalt: SaltGenerator,
  urlVariable: string,
): Promise<void> {
  const refusal = findExistingRoleRefusal(state);
  if (refusal !== undefined) {
    throw new WebRoleScriptInvalidUrlError(refusal, urlVariable);
  }
  await client.query(
    await formatStatement(
      client,
      `ALTER ROLE %I WITH ${ROLE_ATTRIBUTES} PASSWORD %L`,
      credentials,
      generateSalt,
    ),
  );
}

async function createOrAlterRole(
  client: RoleStatementClient,
  credentials: WebLoginRoleCredentials,
  generateSalt: SaltGenerator,
  urlVariable: string,
): Promise<WebLoginRoleOutcome> {
  const existing = await readExistingRole(client, credentials.roleName);
  if (existing !== undefined) {
    await alterExistingRole(client, existing, credentials, generateSalt, urlVariable);
    return 'updated';
  }
  await client.query(`savepoint ${CREATE_SAVEPOINT}`);
  try {
    await client.query(
      await formatStatement(
        client,
        `CREATE ROLE %I WITH ${ROLE_ATTRIBUTES} PASSWORD %L`,
        credentials,
        generateSalt,
      ),
    );
    return 'created';
  } catch (error) {
    if (!isRoleAlreadyCreated(error)) {
      throw error;
    }
    // Another process created it between the lookup and CREATE: check that role like any other.
    await client.query(`rollback to savepoint ${CREATE_SAVEPOINT}`);
    const created = await readExistingRole(client, credentials.roleName);
    if (created === undefined) {
      throw error;
    }
    await alterExistingRole(client, created, credentials, generateSalt, urlVariable);
    return 'updated';
  }
}

/** Refuses a role that already belongs to another of the web's group roles: it would hold both rights. */
async function refuseMemberOfAnotherGroup(
  client: RoleStatementClient,
  roleName: string,
  purpose: LoginRolePurpose,
): Promise<void> {
  const otherGroups = GROUP_ROLES.filter((groupRole) => groupRole !== purpose.groupRole);
  const memberships = await client.query(
    `select 1 from pg_auth_members m
       join pg_roles member on member.oid = m.member
       join pg_roles granted on granted.oid = m.roleid
      where member.rolname = $1 and granted.rolname = any($2::text[])`,
    [roleName, otherGroups],
  );
  if (memberships.rows.length > 0) {
    throw new WebRoleScriptInvalidUrlError(
      `the role "${roleName}" already belongs to ${otherGroups.join(', ')}; each URL needs its own login role`,
      purpose.urlVariable,
    );
  }
}

/**
 * Creates the login role, or updates the password and attributes of an existing unprivileged one,
 * then grants it the purpose's group role, all in one transaction: any failure (a refusal, a failed
 * GRANT) rolls back everything, so no half-made role is left behind. Runs as the owner on `client`,
 * which must not be inside a transaction already. Never logs or returns the password, and never sends
 * it: the statements carry a SCRAM-SHA-256 verifier computed here from a fresh salt.
 */
export async function ensureLoginRole(
  client: RoleStatementClient,
  credentials: WebLoginRoleCredentials,
  purpose: LoginRolePurpose,
  generateSalt: SaltGenerator = randomSalt,
): Promise<WebLoginRoleOutcome> {
  const { groupRole, urlVariable, migration } = purpose;
  if (GROUP_ROLES.includes(credentials.roleName)) {
    throw new WebRoleScriptInvalidUrlError(
      `"${credentials.roleName}" is a NOLOGIN group role, not a login role`,
      urlVariable,
    );
  }
  await client.query('begin');
  try {
    const group = await client.query('select 1 from pg_roles where rolname = $1', [groupRole]);
    if (group.rows.length === 0) {
      throw new DatabaseConfigurationError(
        `The group role ${groupRole} does not exist yet; run \`just db-migrate\` first (migration ${migration} creates it).`,
      );
    }
    const outcome = await createOrAlterRole(client, credentials, generateSalt, urlVariable);
    await refuseMemberOfAnotherGroup(client, credentials.roleName, purpose);
    await client.query(
      `GRANT ${quotePostgresIdentifier(groupRole)} TO ${quotePostgresIdentifier(credentials.roleName)}`,
    );
    await client.query('commit');
    return outcome;
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
}

/** {@link ensureLoginRole} for the site's read-only login. */
export function ensureWebLoginRole(
  client: RoleStatementClient,
  credentials: WebLoginRoleCredentials,
  generateSalt?: SaltGenerator,
): Promise<WebLoginRoleOutcome> {
  return ensureLoginRole(client, credentials, WEB_READER_LOGIN, generateSalt);
}
