/**
 * M1-09 conventions and documentation contracts (acceptance, tester). No I/O beyond reading source.
 *
 * - A18: no file under packages/db/src writes `process.env`, by any route (assignment, delete,
 *   Object.assign, Reflect, defineProperty, an alias, vi.stubEnv); the round-2 outcomes test asserts
 *   on `xmin` and carries no time-ordering dependency.
 * - A7c: the foreign-key edges whose parent is a removable table are exactly the three the design names.
 * - A11 / A19 / A4 / A6 / A17: scripts use loadEnv, INDIANA_STATE_FIPS lives in @just-us/db only, the
 *   documented contracts are in the source they are promised in.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isJustUsError, JustUsError } from '@just-us/shared';
import { getTableName, is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as errorModule from './errors.js';
import { DbError } from './errors.js';
import * as databasePackage from './index.js';
import * as schema from './schema/index.js';

const SOURCE_ROOT = fileURLToPath(new URL('.', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const THIS_FILE = basename(fileURLToPath(import.meta.url));
/** Spells the forbidden patterns out as string-literal examples; it is the other scan, not a writer. */
const SCAN_FIXTURE_FILE = 'no-env-mutation.test.ts';

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

function listFiles(root: string, extension: string): ReadonlyArray<string> {
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith(extension) && !path.includes('node_modules'))
    .map((path) => join(root, path));
}

/** Source without comments and string-free of nothing else: good enough for pattern scans. */
function withoutComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

describe('A18: nothing under packages/db/src writes process.env', () => {
  // Built from parts so this file does not contain the text it forbids elsewhere.
  const ENV = ['process', 'env'].join('\\.');
  const WRITE_ROUTES: ReadonlyArray<readonly [string, RegExp]> = [
    [
      'key assignment',
      new RegExp(
        `${ENV}\\s*(?:\\.\\s*[\\w$]+|\\[[^\\]]+\\])\\s*(?:=(?!=)|\\+=|\\?\\?=|\\|\\|=|&&=)`,
      ),
    ],
    ['key delete', new RegExp(`\\bdelete\\s+${ENV}`)],
    ['wholesale replacement', new RegExp(`${ENV}\\s*=(?!=)`)],
    ['Object.assign', new RegExp(`Object\\s*\\.\\s*assign\\s*\\(\\s*${ENV}`)],
    [
      'Reflect',
      new RegExp(`Reflect\\s*\\.\\s*(?:set|deleteProperty|defineProperty)\\s*\\(\\s*${ENV}`),
    ],
    ['Object.defineProperty', new RegExp(`Object\\s*\\.\\s*defineProperty\\s*\\(\\s*${ENV}`)],
    ['vitest stubEnv', /\bvi\s*\.\s*(?:stubEnv|unstubAllEnvs)\s*\(/],
    [
      'destructuring assignment target',
      new RegExp(`:\\s*${ENV}\\s*\\.\\s*[\\w$]+\\s*[,}][^=]*\\}\\s*=(?!=)`),
    ],
  ];
  const ALIAS_DECLARATION = new RegExp(
    `\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${ENV}\\s*[;,\\n]`,
  );

  function findWrites(code: string): ReadonlyArray<string> {
    const cleaned = withoutComments(code);
    const found = WRITE_ROUTES.filter(([, pattern]) => pattern.test(cleaned)).map(
      ([label]) => label,
    );
    const alias = ALIAS_DECLARATION.exec(cleaned)?.[1];
    if (alias !== undefined) {
      const aliasWrite = new RegExp(
        `\\b${alias}\\s*(?:\\.\\s*[\\w$]+|\\[[^\\]]+\\])\\s*(?:=(?!=)|\\+=|\\?\\?=)|\\bdelete\\s+${alias}\\b`,
      );
      if (aliasWrite.test(cleaned)) {
        found.push('write through an alias of process.env');
      }
    }
    return found;
  }

  const files = listFiles(SOURCE_ROOT, '.ts').filter(
    (path) => basename(path) !== THIS_FILE && basename(path) !== SCAN_FIXTURE_FILE,
  );

  it('scans the whole package, tests included', () => {
    expect(files.length).toBeGreaterThan(80);
    expect(files.some((path) => path.endsWith('.integration.test.ts'))).toBe(true);
    expect(
      files.some((path) => path.endsWith('migration-and-scripts.acceptance.integration.test.ts')),
    ).toBe(true);
  });

  it('finds no write in any file', () => {
    const offenders = files.flatMap((path) => {
      const routes = findWrites(read(path));
      return routes.length === 0 ? [] : [`${path.slice(SOURCE_ROOT.length)}: ${routes.join(', ')}`];
    });
    expect(offenders).toEqual([]);
  });

  // Examples are assembled at run time: written out, they would trip the sibling scan of this folder.
  const PE = ['process', 'env'].join('.');
  it.each([
    [`${PE}.X = "1";`, 'key assignment'],
    [`${PE}["X"] ??= "1";`, 'key assignment'],
    [`delete ${PE}.X;`, 'key delete'],
    [`${PE} = {};`, 'wholesale replacement'],
    [`Object.assign(${PE}, { A: "1" });`, 'Object.assign'],
    [`Reflect.set(${PE}, "A", "1");`, 'Reflect'],
    [`Object.defineProperty(${PE}, "A", { value: "1" });`, 'Object.defineProperty'],
    ['vi.stubEnv("A", "1");', 'vitest stubEnv'],
    [
      `const environment = ${PE};\nenvironment.TEST_DATABASE_URL = "x";`,
      'write through an alias of process.env',
    ],
  ])('detects %s', (code, label) => {
    expect(findWrites(code)).toContain(label);
  });

  it.each([
    'const value = process.env.TEST_DATABASE_URL;',
    'if (process.env.X === undefined) {}',
    'execFile(node, args, { env: { ...process.env, X: "1" } });',
    'resolveTestDatabaseConnectionString(process.env);',
    `// ${PE}.X = "1" in a comment`,
    'const environment = process.env;\nconst copy = { ...environment, X: "1" };',
  ])('does not flag the read %s', (code) => {
    expect(findWrites(code)).toEqual([]);
  });

  it('the round-2 outcomes test asserts on xmin and orders nothing by time', () => {
    const source = read(
      join(SOURCE_ROOT, 'loaders', 'upsert-by-source-key.round2.integration.test.ts'),
    );
    const start = source.indexOf("it('reports inserted/updated/unchanged per row in a mixed batch");
    expect(start).toBeGreaterThan(-1);
    const next = source.indexOf("\n    it('", start + 10);
    const body = withoutComments(source.slice(start, next === -1 ? undefined : next));

    expect(body).toMatch(/xmin/);
    expect(body).not.toMatch(/setTimeout|delay\(|sleep|useFakeTimers|setSystemTime/);
    // Equality of updatedAt for the untouched row is clock-independent; any ordering is not.
    expect(body).not.toMatch(
      /toBeGreaterThan|toBeLessThan|toBeGreaterThanOrEqual|toBeLessThanOrEqual/,
    );
    expect(body).not.toMatch(/updatedAt[^;\n]*(?:<|>)\s*[A-Za-z]/);
  });
});

describe('A7c: the foreign-key edges into removable tables', () => {
  const exportedSchemaValues: ReadonlyArray<unknown> = Object.values(schema);
  const tables = exportedSchemaValues.filter((value): value is PgTable => is(value, PgTable));
  const removableNames = new Set(
    tables
      .filter((table) =>
        getTableConfig(table).columns.some((column) => column.name === 'removed_at'),
      )
      .map((table) => getTableName(table)),
  );

  it('are exactly summaries→bill_versions, summaries→votes and vote_positions→votes', () => {
    const edges = tables.flatMap((table) =>
      getTableConfig(table).foreignKeys.flatMap((foreignKey) => {
        const reference = foreignKey.reference();
        const parent = getTableName(reference.foreignTable);
        return removableNames.has(parent)
          ? reference.columns.map((column) => `${getTableName(table)}.${column.name} -> ${parent}`)
          : [];
      }),
    );
    expect(edges.sort()).toEqual([
      'summaries.bill_version_id -> bill_versions',
      'summaries.vote_id -> votes',
      'vote_positions.vote_id -> votes',
    ]);
  });

  it('the removable tables are the seven the soft-delete design names', () => {
    expect([...removableNames].sort()).toEqual([
      'bill_actions',
      'bill_versions',
      'sponsorships',
      'subscriber_districts',
      'terms',
      'vote_positions',
      'votes',
    ]);
  });
});

describe('A11: DbError sits on the shared JustUsError', () => {
  it('every exported error class is a DbError and a JustUsError with a DB_ code', () => {
    const exportedValues: ReadonlyArray<unknown> = Object.values(errorModule);
    const classes = exportedValues.filter(
      (value): value is new (...args: never[]) => Error =>
        typeof value === 'function' && value.prototype instanceof Error,
    );
    expect(classes.length).toBeGreaterThanOrEqual(10);
    for (const errorClass of classes) {
      expect(
        errorClass.prototype instanceof DbError || errorClass === DbError,
        errorClass.name,
      ).toBe(true);
      expect(
        errorClass.prototype instanceof JustUsError || errorClass === DbError,
        errorClass.name,
      ).toBe(true);
    }
  });

  it('isJustUsError recognizes the new errors and exposes a stable DB_ code', () => {
    const samples = [
      new errorModule.AdvisoryLockTimeoutError(
        1,
        { timeoutMillis: 1_000, lockName: 'the x lock', remedy: 'wait' },
        new Error('cause'),
      ),
      new errorModule.DatabaseResetRefusedError(
        'remote-host',
        'DATABASE_URL',
        'db.example.com:5432/justus',
      ),
      new errorModule.ScriptUsageError('bad', 'Usage: x'),
      new errorModule.InvalidLoaderArgumentError('bad'),
    ];
    for (const sample of samples) {
      expect(isJustUsError(sample)).toBe(true);
      expect(sample.code).toMatch(/^DB_[A-Z_]+$/);
      expect(sample.name).toBe(sample.constructor.name);
    }
  });
});

describe('A11: scripts adopt loadEnv', () => {
  it.each(['migrate.ts', 'seed.ts', 'reset.ts', 'clean-test-databases.ts'])(
    '%s reads configuration through loadEnv and never process.env',
    (file) => {
      const code = withoutComments(read(join(SOURCE_ROOT, file)));
      expect(code).toMatch(/import \{[^}]*\bloadEnv\b[^}]*\} from '@just-us\/shared'/);
      expect(code).toMatch(/loadEnv\(\)/);
      expect(code).not.toMatch(/process\.env/);
    },
  );

  it('the old environment reader is gone', () => {
    expect(existsSync(join(SOURCE_ROOT, 'environment.ts'))).toBe(false);
    expect(existsSync(join(SOURCE_ROOT, 'environment.test.ts'))).toBe(false);
  });
});

describe('A19: INDIANA_STATE_FIPS', () => {
  it('is exported from @just-us/db as "18"', () => {
    expect(databasePackage.INDIANA_STATE_FIPS).toBe('18');
  });

  it('geo has no local copy and imports the constant from @just-us/db', () => {
    const geoFiles = listFiles(join(REPO_ROOT, 'packages', 'geo', 'src'), '.ts');
    const definitions = geoFiles.filter((path) =>
      /\b(?:const|let|var)\s+INDIANA_STATE_FIPS\b/.test(withoutComments(read(path))),
    );
    expect(definitions).toEqual([]);
    const users = geoFiles.filter((path) =>
      /\bINDIANA_STATE_FIPS\b/.test(withoutComments(read(path))),
    );
    expect(users.length).toBeGreaterThan(0);
    for (const path of users) {
      expect(read(path), path).toMatch(
        /import \{[^}]*\bINDIANA_STATE_FIPS\b[^}]*\} from '@just-us\/db'/,
      );
    }
  });
});

describe('documentation contracts promised by the card', () => {
  const loaders = join(SOURCE_ROOT, 'loaders');

  it('A4: replaceChildSet says its guarantees hold under READ COMMITTED only', () => {
    const doc = read(join(loaders, 'replace-child-set.ts'));
    expect(doc).toMatch(/READ COMMITTED/);
    expect(doc).toMatch(/REPEATABLE READ|SERIALIZABLE/);
  });

  it('A1: the insert-only placeholder note says managing slug takes FOR UPDATE and insert-only FOR NO KEY UPDATE', () => {
    const doc = read(join(loaders, 'conflict-update.ts'));
    expect(doc).toMatch(/slug/);
    expect(doc).toMatch(/FOR UPDATE/);
    expect(doc).toMatch(/FOR NO KEY UPDATE/);
  });

  it('A6: the PG 18 note is dated and names RETURNING old/new', () => {
    const doc = read(join(loaders, 'upsert-outcome.ts'));
    expect(doc).toMatch(/TODO\(PG18\)/);
    expect(doc).toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(doc).toMatch(/RETURNING old/i);
  });

  it('A21: no loader still claims every ingest command holds a per-scope advisory lock', () => {
    for (const file of listFiles(loaders, '.ts').filter((path) => !path.includes('.test.'))) {
      expect(read(file), file).not.toMatch(
        /ingest commands avoid|each holds a per-scope advisory lock/i,
      );
    }
  });

  it('A14: the schema-conformance suite reads the catalog before its first case and never inside one', () => {
    const source = withoutComments(
      read(join(SOURCE_ROOT, 'schema', 'schema-conformance.acceptance.integration.test.ts')),
    );
    const firstCase = source.search(/\bit(?:\.each\([^)]*\))?\(/);
    expect(firstCase).toBeGreaterThan(-1);
    const queriesInsideCases = [...source.matchAll(/\.(?:query|execute)\(/g)].filter(
      (match) => match.index > firstCase,
    );
    expect(
      queriesInsideCases.map((match) => source.slice(match.index - 20, match.index + 40)),
    ).toEqual([]);
    expect(source).not.toMatch(/truncat/i);
  });

  it('A13: scratch copies are git-ignored', () => {
    expect(read(join(REPO_ROOT, '.gitignore'))).toMatch(/packages\/db\/\.drizzle-check-\*/);
  });

  it('A14: Vitest’s hookTimeout stays above the lock waits (comment-free numeric check)', () => {
    const config = read(join(REPO_ROOT, 'vitest.config.ts'));
    const hookTimeout = Number(/hookTimeout:\s*([\d_]+)/.exec(config)?.[1]?.replaceAll('_', ''));
    expect(hookTimeout).toBeGreaterThanOrEqual(113_000);
  });

  it('A17: the write policy for legislators, identifiers and terms is documented where the tables are defined', () => {
    const people = read(join(SOURCE_ROOT, 'schema', 'people.ts'));
    const identifiersDoc =
      /\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*export const legislatorIdentifiers/.exec(people)?.[0] ?? '';
    const termsDoc = /\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*export const terms\b/.exec(people)?.[0] ?? '';
    const policy = /all[- ]or[- ]nothing|one transaction/i;
    expect(identifiersDoc, 'legislatorIdentifiers JSDoc').toMatch(policy);
    expect(termsDoc, 'terms JSDoc').toMatch(policy);
  });
});
