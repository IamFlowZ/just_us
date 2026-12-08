/**
 * M1-09 A5 (acceptance, tester): the database the admin helpers resolve from a connection string is
 * the database node-postgres connects to. A seeded fuzz of 200 connection strings with stray `%`,
 * spaces, `+`, unicode and malformed escapes is parsed by `parseDatabaseConnectionString` and by
 * `new pg.Client({ connectionString })` (config parsing only, no connection), and the names must agree.
 *
 * Rules the comparison encodes (design §3.8):
 * - both parse: identical database name, and the maintenance string carries the same user, password,
 *   host and port while naming `postgres`;
 * - ours rejects, pg parses: only for a malformed escape in the database name, which pg keeps as a
 *   literal `%`; so pg's name must contain `%` (failing fast is deliberate);
 * - pg rejects, ours parses: allowed (a bad escape in the password; pg fails at connect time and so
 *   would the maintenance connection), the database name is not in question;
 * - both reject: fine.
 */
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { parseDatabaseConnectionString } from './database-admin.js';
import { DatabaseConfigurationError } from './errors.js';

const FUZZ_CASES = 200;
const MINIMUM_COMPARED_CASES = 60;

/** A small deterministic generator (LCG), so a failure names a reproducible case. */
function createGenerator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const PASSWORD_PARTS = [
  'a',
  'B',
  '7',
  '%',
  ' ',
  '+',
  'é',
  '日',
  '%zz',
  '%2D',
  '%41',
  '%20',
  '_',
  '-',
  '.',
  '!',
  '*',
  '~',
  "'",
  '%e',
  '%4',
  '%G1',
  '😀',
  '%25',
  '%2525',
];
const DATABASE_PARTS = [
  'just',
  'us',
  '_',
  '-',
  '%2D',
  '%41',
  '%20',
  ' ',
  '+',
  'é',
  '日',
  '%e9',
  '%25',
  'x1',
  '😀',
  '%zz',
  '%',
  '%4',
];
const USERS = ['u', 'justus', 'us er', 'ü', 'a%b'];
const HOSTS = ['localhost', '127.0.0.1', 'db.example.com', 'LOCALHOST', 'db-1.internal'];

function generateConnectionStrings(): ReadonlyArray<string> {
  const next = createGenerator(0x5eed_0009);
  const pick = <T>(values: ReadonlyArray<T>): T => values[Math.floor(next() * values.length)] as T;
  const parts = (values: ReadonlyArray<string>): string =>
    Array.from({ length: 1 + Math.floor(next() * 4) }, () => pick(values)).join('');
  return Array.from(
    { length: FUZZ_CASES },
    () =>
      `postgres://${pick(USERS)}:${parts(PASSWORD_PARTS)}@${pick(HOSTS)}:5433/${parts(DATABASE_PARTS)}`,
  );
}

function driverConfig(connectionString: string): pg.Client | undefined {
  try {
    return new pg.Client({ connectionString });
  } catch {
    return undefined;
  }
}

describe('database name parity with node-postgres (A5)', () => {
  const connectionStrings = generateConnectionStrings();

  it('generated 200 distinct-enough strings covering the awkward characters', () => {
    expect(connectionStrings).toHaveLength(FUZZ_CASES);
    expect(new Set(connectionStrings).size).toBeGreaterThan(190);
    expect(connectionStrings.some((value) => value.includes(' '))).toBe(true);
    expect(connectionStrings.some((value) => value.includes('+'))).toBe(true);
    expect(connectionStrings.some((value) => /\P{ASCII}/u.test(value))).toBe(true);
    expect(connectionStrings.some((value) => /%(?![0-9a-f]{2})/i.test(value))).toBe(true);
  });

  it('agrees with pg.Client on the database for every fuzz case', () => {
    let compared = 0;
    const disagreements: string[] = [];
    for (const connectionString of connectionStrings) {
      const driver = driverConfig(connectionString);
      let ours: ReturnType<typeof parseDatabaseConnectionString> | undefined;
      let oursError: unknown;
      try {
        ours = parseDatabaseConnectionString(connectionString);
      } catch (error) {
        oursError = error;
      }

      if (driver === undefined) {
        continue; // pg rejects the string itself: nothing to agree with
      }
      if (ours === undefined) {
        // Deliberate fail-fast: pg would use a database literally named with a '%'.
        if (!(oursError instanceof DatabaseConfigurationError)) {
          disagreements.push(`${connectionString}: threw ${String(oursError)}`);
        } else if (!(driver.database ?? '').includes('%')) {
          disagreements.push(
            `${connectionString}: rejected, but pg's database "${driver.database}" has no %`,
          );
        }
        continue;
      }
      compared += 1;
      if (ours.databaseName !== driver.database) {
        disagreements.push(
          `${connectionString}: ours "${ours.databaseName}" vs pg "${driver.database}"`,
        );
      }
      const maintenance = driverConfig(ours.maintenanceConnectionString);
      if (maintenance === undefined) {
        disagreements.push(`${connectionString}: maintenance string unparseable by pg`);
        continue;
      }
      if (
        maintenance.database !== 'postgres' ||
        maintenance.user !== driver.user ||
        maintenance.password !== driver.password ||
        maintenance.host?.toLowerCase() !== driver.host?.toLowerCase() ||
        maintenance.port !== driver.port
      ) {
        disagreements.push(
          `${connectionString}: maintenance connection differs (${JSON.stringify({
            user: [driver.user, maintenance.user],
            password: [driver.password === maintenance.password],
            host: [driver.host, maintenance.host],
            port: [driver.port, maintenance.port],
            database: maintenance.database,
          })})`,
        );
      }
    }

    expect(disagreements).toEqual([]);
    expect(compared).toBeGreaterThanOrEqual(MINIMUM_COMPARED_CASES);
  });

  it.each([
    [
      'a valid escape with a hex letter in the name, clean elsewhere',
      'postgres://u:p@localhost:5433/just%2Dus',
      'just-us',
    ],
    [
      'a stray % in the password changes how the name decodes',
      'postgres://u:pa%ss@localhost:5433/just%2Dus',
      'just%2Dus',
    ],
    [
      'a space in the password changes how the name decodes',
      'postgres://u:p w@localhost:5433/just%2Dus',
      'just%2Dus',
    ],
    [
      'a malformed escape in the password leaves a plain escaped space',
      'postgres://u:pa%zz@localhost:5433/a%20b',
      'a b',
    ],
    ['a space in the user part', 'postgres://us er:p@localhost:5433/just%2Dus', 'just%2Dus'],
    ['unicode in the password', 'postgres://u:pä日@localhost:5433/just%2Dus', 'just-us'],
    [
      'a plus in the password (not a space)',
      'postgres://u:a+b@localhost:5433/just%2Dus',
      'just-us',
    ],
    ['everything clean', 'postgres://u:p@localhost:5433/justus_test', 'justus_test'],
  ])('%s', (_label, connectionString, expectedName) => {
    expect(driverConfig(connectionString)?.database).toBe(expectedName);
    expect(parseDatabaseConnectionString(connectionString).databaseName).toBe(expectedName);
  });

  it('rejects a malformed escape in the database name itself, with a message free of credentials', () => {
    const secret = 'Zq9-do-not-leak';
    let thrown: unknown;
    try {
      parseDatabaseConnectionString(`postgres://u:${secret}@localhost:5433/ju%zzs`);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DatabaseConfigurationError);
    expect((thrown as Error).message).not.toContain(secret);
  });
});
