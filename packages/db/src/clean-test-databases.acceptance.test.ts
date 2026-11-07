/**
 * M1-09 A20 (acceptance, tester), pure part: which database names `just db-clean-test` may ever
 * select, how it plans, what it prints, and that nothing in it can terminate a session (no FORCE).
 * Derived from the design's §3.10 and §4.7.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ScriptUsageError } from './errors.js';
import {
  buildFreshDatabaseName,
  CLEAN_TEST_USAGE,
  formatThrowawayCleanupPreview,
  formatThrowawayCleanupResult,
  isThrowawayDatabaseName,
  parseCleanTestArguments,
  planThrowawayCleanup,
} from './throwaway-databases.js';

const HEX = '0123456789ab';

describe('isThrowawayDatabaseName: exactly the two shapes the helpers create', () => {
  it.each([
    `justus_test_fresh_${HEX}`,
    `justus_m1_09_test_fresh_${HEX}`,
    `justus_m1_12_test_fresh_${HEX}`,
    `a_test_fresh_ffffffffffff`,
    `justus_ingest_${HEX}_test`,
    `justus_m1_09_ingest_${HEX}_test`,
    `justus_m1_12_ingest_${HEX}_test`,
    `x_ingest_000000000000_test`,
  ])('selects %s', (name) => {
    expect(isThrowawayDatabaseName(name)).toBe(true);
  });

  it.each([
    // the databases that must survive
    'justus',
    'justus_test',
    'justus_production',
    'justus_m1_09_test',
    'justus_m1_12_test',
    'postgres',
    'template1',
    // substring look-alikes
    'xjustus_test_abc',
    'justus_test_abc',
    'justus_test_fresh',
    'justus_test_fresh_',
    `justus_fresh_${HEX}`,
    `justus_test_fresh_${HEX}x`,
    `justus_test_fresh_${HEX}_test`,
    `justus_test_fresh_${HEX}_production`,
    `justus_ingest_${HEX}`,
    // hex length and alphabet
    'justus_test_fresh_0123456789a',
    'justus_test_fresh_0123456789abc',
    'justus_test_fresh_0123456789AB',
    'justus_test_fresh_0123456789ag',
    'justus_test_fresh_0123456789a-',
    'justus_ingest_0123456789a_test',
    'justus_ingest_0123456789abc_test',
    'justus_ingest_0123456789AB_test',
    // case of the fixed parts
    `justus_TEST_FRESH_${HEX}`,
    `justus_Test_fresh_${HEX}`,
    `justus_INGEST_${HEX}_TEST`,
    // empty stem, stray text, whitespace, control characters
    `_test_fresh_${HEX}`,
    `_ingest_${HEX}_test`,
    `justus_test_fresh_${HEX} `,
    `justus_test_fresh_${HEX}\n`,
    `justus\n_test_fresh_${HEX}`,
    `justus_test_fresh_${HEX}\ndrop database justus`,
    `justus_ingest_${HEX}_test\n`,
    '',
    '_test',
  ])('never selects %j', (name) => {
    expect(isThrowawayDatabaseName(name)).toBe(false);
  });
});

describe('buildFreshDatabaseName', () => {
  it('builds <test database>_fresh_<hex>, a name the matcher selects', () => {
    const name = buildFreshDatabaseName('justus_m1_09_test', HEX);
    expect(name).toBe(`justus_m1_09_test_fresh_${HEX}`);
    expect(isThrowawayDatabaseName(name)).toBe(true);
  });

  it.each([
    '',
    'abc',
    '0123456789a',
    '0123456789abc',
    '0123456789AB',
    '0123456789ag',
    'zzzzzzzzzzzz',
  ])('rejects the suffix %j with RangeError', (suffix) => {
    expect(() => buildFreshDatabaseName('justus_test', suffix)).toThrow(RangeError);
  });

  it.each(['justus', 'justus_production', 'justus_testing', ''])(
    'rejects a base that does not end in _test (%j), so production can never be derived',
    (base) => {
      expect(() => buildFreshDatabaseName(base, HEX)).toThrow(RangeError);
    },
  );
});

describe('planThrowawayCleanup', () => {
  const databases = [
    { name: 'justus', sessions: 0 },
    { name: 'justus_test', sessions: 0 },
    { name: 'justus_production', sessions: 0 },
    { name: 'justus_m1_12_test', sessions: 0 },
    { name: 'postgres', sessions: 1 },
    { name: 'xjustus_test_abc', sessions: 0 },
    { name: `justus_test_fresh_${'c'.repeat(12)}`, sessions: 0 },
    { name: `justus_test_fresh_${'a'.repeat(12)}`, sessions: 0 },
    { name: `justus_m1_12_ingest_${'b'.repeat(12)}_test`, sessions: 2 },
    { name: `justus_m1_09_ingest_${'d'.repeat(12)}_test`, sessions: 0 },
  ];

  it('splits idle from in-use, sorted by name, and ignores everything else', () => {
    expect(planThrowawayCleanup(databases)).toEqual({
      drop: [
        `justus_m1_09_ingest_${'d'.repeat(12)}_test`,
        `justus_test_fresh_${'a'.repeat(12)}`,
        `justus_test_fresh_${'c'.repeat(12)}`,
      ],
      inUse: [`justus_m1_12_ingest_${'b'.repeat(12)}_test`],
    });
  });

  it('never puts a protected or ordinary database in either list, whatever its session count', () => {
    const plan = planThrowawayCleanup(databases);
    const everything = [...plan.drop, ...plan.inUse];
    for (const protectedName of [
      'justus',
      'justus_test',
      'justus_production',
      'justus_m1_12_test',
      'postgres',
    ]) {
      expect(everything).not.toContain(protectedName);
    }
  });

  it('is deterministic regardless of input order and does not mutate its input', () => {
    const reversed = [...databases].reverse();
    const snapshot = JSON.stringify(reversed);
    expect(planThrowawayCleanup(reversed)).toEqual(planThrowawayCleanup(databases));
    expect(JSON.stringify(reversed)).toBe(snapshot);
  });

  it('an empty server yields an empty plan', () => {
    expect(planThrowawayCleanup([])).toEqual({ drop: [], inUse: [] });
  });
});

describe('output', () => {
  it('the dry-run preview lists what it would drop and what is in use, and says nothing was dropped', () => {
    const text = formatThrowawayCleanupPreview('localhost:5433/justus_test', {
      drop: ['a_test_fresh_000000000000', 'b_ingest_111111111111_test'],
      inUse: ['c_test_fresh_222222222222'],
    });
    expect(text).toContain('a_test_fresh_000000000000');
    expect(text).toContain('b_ingest_111111111111_test');
    expect(text).toContain('c_test_fresh_222222222222');
    expect(text).toMatch(/nothing was dropped/i);
    expect(text).toContain('localhost:5433/justus_test');
    expect(text).not.toMatch(/password|postgres:\/\//i);
  });

  it('an empty preview says (none) instead of printing nothing', () => {
    const text = formatThrowawayCleanupPreview('localhost:5433/justus_test', {
      drop: [],
      inUse: [],
    });
    expect(text.match(/\(none\)/g)).toHaveLength(2);
  });

  it('the result line states counts and names for dropped and in-use', () => {
    expect(
      formatThrowawayCleanupResult({ dropped: ['a_test_fresh_000000000000'], inUse: ['b', 'c'] }),
    ).toBe('Dropped 1 throwaway test databases: a_test_fresh_000000000000; left 2 in use: b, c');
    expect(formatThrowawayCleanupResult({ dropped: [], inUse: [] })).toContain('Dropped 0');
  });
});

describe('argv', () => {
  it('accepts nothing and --dry-run', () => {
    expect(parseCleanTestArguments([])).toEqual({ dryRun: false });
    expect(parseCleanTestArguments(['--dry-run'])).toEqual({ dryRun: true });
  });

  it.each([
    ['--force'],
    ['--dryrun'],
    ['--dry-run=true'],
    ['--DRY-RUN'],
    ['-n'],
    ['dry-run'],
    ['--all'],
    ['--drop-in-use'],
    [''],
    ['--dry-run', '--dry-run'],
    ['--dry-run', '--force'],
    ['--force', '--dry-run'],
  ])('rejects %j with ScriptUsageError and the usage line', (...argv) => {
    let thrown: unknown;
    try {
      parseCleanTestArguments(argv);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ScriptUsageError);
    expect((thrown as ScriptUsageError).code).toBe('DB_SCRIPT_USAGE');
    expect((thrown as ScriptUsageError).message).toContain(CLEAN_TEST_USAGE);
  });
});

describe('no FORCE anywhere on the drop path', () => {
  const sourceDirectory = fileURLToPath(new URL('.', import.meta.url));
  const read = (file: string): string => readFileSync(`${sourceDirectory}${file}`, 'utf8');

  function stripComments(code: string): string {
    return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  }

  it.each(['clean-test-databases.ts', 'throwaway-databases.ts'])(
    '%s contains no force or terminate wording in code',
    (file) => {
      expect(stripComments(read(file))).not.toMatch(
        /\bforce\b|pg_terminate_backend|pg_cancel_backend/i,
      );
    },
  );

  it('dropDatabaseIfIdle (and only it) is free of force and terminate', () => {
    const source = stripComments(read('database-admin.ts'));
    const start = source.indexOf('export async function dropDatabaseIfIdle');
    expect(start).toBeGreaterThan(-1);
    const end = source.indexOf('\nexport ', start + 1);
    const body = source.slice(start, end === -1 ? undefined : end);
    expect(body).toContain('drop database if exists');
    expect(body).not.toMatch(/\bforce\b|pg_terminate_backend|pg_cancel_backend/i);
  });

  it('the script drops only through dropDatabaseIfIdle, never through dropDatabase / recreateDatabase', () => {
    const code = stripComments(read('clean-test-databases.ts'));
    expect(code).toContain('dropDatabaseIfIdle');
    expect(code).not.toMatch(/\bdropDatabase\b|\brecreateDatabase\b/);
  });
});
