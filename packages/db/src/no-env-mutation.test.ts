/**
 * M1-09 A18: no file under packages/db/src assigns to or deletes a `process.env` key. Vitest runs
 * several test files in one worker process; a test that rewrote TEST_DATABASE_URL for a moment made
 * 23 sibling suites fail with "TEST_DATABASE_URL is not set" on main. Code takes an injected
 * environment or connection string instead (`resolveTestDatabaseConnectionString(environment)`,
 * `connectTestDatabase({ connectionString })`, `loadEnv(source)`), and child processes get their
 * own `env`. A pattern scan; this file excludes itself because it spells the patterns out.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SOURCE_ROOT = fileURLToPath(new URL('.', import.meta.url));
const THIS_FILE_NAME = basename(fileURLToPath(import.meta.url));

/** `process.env.X`, `process.env['X']` or `process.env[name]`, as written in source. */
const ENV_KEY = String.raw`process\.env\s*(?:\.\s*[A-Za-z_$][\w$]*|\[[^\]]+\])`;
/** Each way to write into process.env, with what the failure message calls it. */
const ENV_MUTATIONS: ReadonlyArray<readonly [string, RegExp]> = [
  ['an assignment to a key', new RegExp(`${ENV_KEY}\\s*(?:=(?!=)|\\+=|-=|\\?\\?=|\\|\\|=|&&=)`)],
  ['a delete of a key', new RegExp(`\\bdelete\\s+${ENV_KEY}`)],
  ['a replacement of process.env', /\bprocess\.env\s*=(?!=)/],
  ['Object.assign into process.env', /Object\.assign\(\s*process\.env\b/],
  ['Reflect on process.env', /Reflect\.(?:set|deleteProperty|defineProperty)\(\s*process\.env\b/],
];

/** Every .ts file under packages/db/src except this one, relative to it. */
function listSourceFiles(): ReadonlyArray<string> {
  return readdirSync(SOURCE_ROOT, { recursive: true, encoding: 'utf8' }).filter(
    (path) => path.endsWith('.ts') && basename(path) !== THIS_FILE_NAME,
  );
}

/** What `code` does to process.env, by ENV_MUTATIONS label; empty when it only reads. */
function findEnvironmentMutations(code: string): ReadonlyArray<string> {
  return ENV_MUTATIONS.filter(([, pattern]) => pattern.test(code)).map(([label]) => label);
}

describe('no process.env mutation in packages/db (M1-09 A18)', () => {
  const files = listSourceFiles();

  it('scans the whole package, tests included', () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.some((path) => path.endsWith('.integration.test.ts'))).toBe(true);
  });

  it.each(files)('%s neither assigns nor deletes a process.env key', (path) => {
    expect(findEnvironmentMutations(readFileSync(join(SOURCE_ROOT, path), 'utf8'))).toEqual([]);
  });

  it.each([
    ["process.env.TEST_DATABASE_URL = 'postgres://x/y_test';", 'an assignment to a key'],
    ["process.env['TEST_DATABASE_URL'] = value;", 'an assignment to a key'],
    ['process.env[TEST_DATABASE_URL_VARIABLE] = originalUrl;', 'an assignment to a key'],
    ['process.env.TZ ??= "UTC";', 'an assignment to a key'],
    ['delete process.env[TEST_DATABASE_URL_VARIABLE];', 'a delete of a key'],
    ['delete process.env.DATABASE_URL;', 'a delete of a key'],
    ['process.env = { ...saved };', 'a replacement of process.env'],
    ['Object.assign(process.env, overrides);', 'Object.assign into process.env'],
    ["Reflect.deleteProperty(process.env, 'X');", 'Reflect on process.env'],
  ])('flags %s', (code, label) => {
    expect(findEnvironmentMutations(code)).toContain(label);
  });

  it.each([
    'const value = process.env[TEST_DATABASE_URL_VARIABLE];',
    "if (process.env.TEST_DATABASE_URL === undefined) { throw new Error('unset'); }",
    'resolveTestDatabaseConnectionString(process.env);',
    'const { DATABASE_URL: _omitted, ...rest } = process.env;',
    'execFile(node, args, { env: { ...process.env, ...overrides } });',
  ])('allows the read %s', (code) => {
    expect(findEnvironmentMutations(code)).toEqual([]);
  });
});
