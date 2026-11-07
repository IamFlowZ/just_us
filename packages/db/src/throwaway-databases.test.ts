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

describe('buildFreshDatabaseName', () => {
  it('appends _fresh_<12 hex> to the test database name', () => {
    expect(buildFreshDatabaseName('justus_test', HEX)).toBe('justus_test_fresh_0123456789ab');
    expect(buildFreshDatabaseName('justus_m1_09_test', 'abcdef012345')).toBe(
      'justus_m1_09_test_fresh_abcdef012345',
    );
  });

  it('builds only names the matcher recognizes', () => {
    expect(isThrowawayDatabaseName(buildFreshDatabaseName('justus_m1_14_test', HEX))).toBe(true);
  });

  it.each(['0123456789AB', '0123456789a', '0123456789abc', 'ghijklmnopqr', ''])(
    'rejects the random part %j',
    (randomHex) => {
      expect(() => buildFreshDatabaseName('justus_test', randomHex)).toThrow(RangeError);
    },
  );

  it('rejects a base that is not a _test database, so no other database is ever named like one', () => {
    expect(() => buildFreshDatabaseName('justus', HEX)).toThrow(RangeError);
    expect(() => buildFreshDatabaseName('justus_production', HEX)).toThrow(/ending in "_test"/);
  });
});

describe('isThrowawayDatabaseName', () => {
  it.each([
    'justus_test_fresh_0123456789ab',
    'justus_m1_14_test_fresh_0123456789ab',
    'justus_ingest_0123456789ab_test',
    'justus_m1_14_ingest_0123456789ab_test',
    'justus_m1_04_ingest_fedcba987654_test',
  ])('matches %s', (databaseName) => {
    expect(isThrowawayDatabaseName(databaseName)).toBe(true);
  });

  it.each([
    'justus',
    'justus_test',
    'justus_production',
    'justus_m1_09_test',
    'justus_m1_12_test',
    'justus_m1_14_test',
    'postgres',
    'template1',
    'justus_test_fresh_0123456789AB',
    'justus_test_fresh_0123456789a',
    'justus_test_fresh_0123456789abc',
    'justus_fresh_0123456789ab',
    'justus_ingest_0123456789ab',
    'justus_test_fresh_0123456789ab_production',
    'justus_ingest_0123456789ab_test_old',
    '_test_fresh_0123456789ab',
    'justus_test_m1_02_scratch_migrate_0123abcd',
    ' justus_test_fresh_0123456789ab',
    'just us_test_fresh_0123456789ab',
    '\tjustus_ingest_0123456789ab_test',
    'justus\n_ingest_0123456789ab_test',
  ])('does not match %s', (databaseName) => {
    expect(isThrowawayDatabaseName(databaseName)).toBe(false);
  });
});

describe('planThrowawayCleanup', () => {
  it('drops idle throwaways, leaves busy ones, ignores every other database, sorted by name', () => {
    const plan = planThrowawayCleanup([
      { name: 'justus_test_fresh_bbbbbbbbbbbb', sessions: 0 },
      { name: 'justus', sessions: 0 },
      { name: 'justus_m1_12_test', sessions: 0 },
      { name: 'justus_production', sessions: 0 },
      { name: 'justus_m1_09_ingest_cccccccccccc_test', sessions: 2 },
      { name: 'justus_test_fresh_aaaaaaaaaaaa', sessions: 0 },
      { name: 'justus_m1_12_ingest_dddddddddddd_test', sessions: 1 },
      { name: 'postgres', sessions: 1 },
    ]);

    expect(plan).toEqual({
      drop: ['justus_test_fresh_aaaaaaaaaaaa', 'justus_test_fresh_bbbbbbbbbbbb'],
      inUse: ['justus_m1_09_ingest_cccccccccccc_test', 'justus_m1_12_ingest_dddddddddddd_test'],
    });
  });

  it("never selects a sibling card's test database, idle or not", () => {
    for (const sessions of [0, 3]) {
      const plan = planThrowawayCleanup([{ name: 'justus_m1_12_test', sessions }]);
      expect(plan).toEqual({ drop: [], inUse: [] });
    }
  });

  it('never plans to drop an active throwaway: it is reported in use instead', () => {
    const plan = planThrowawayCleanup([
      { name: 'justus_m1_12_test_fresh_0123456789ab', sessions: 1 },
    ]);
    expect(plan.drop).toEqual([]);
    expect(plan.inUse).toEqual(['justus_m1_12_test_fresh_0123456789ab']);
  });
});

describe('parseCleanTestArguments (plain parsing, M1-09 Q5)', () => {
  it('accepts nothing or --dry-run', () => {
    expect(parseCleanTestArguments([])).toEqual({ dryRun: false });
    expect(parseCleanTestArguments(['--dry-run'])).toEqual({ dryRun: true });
  });

  it.each([[['--force']], [['--dry-run', '--dry-run']], [['--dry-run', 'x']], [['dry-run']]])(
    'rejects %j with the usage line',
    (argv) => {
      expect(() => parseCleanTestArguments(argv)).toThrow(ScriptUsageError);
      expect(() => parseCleanTestArguments(argv)).toThrow(CLEAN_TEST_USAGE);
    },
  );
});

describe('cleanup messages', () => {
  it('previews both lists without dropping', () => {
    expect(
      formatThrowawayCleanupPreview('localhost:5433/justus_test', {
        drop: ['a_test_fresh_0123456789ab'],
        inUse: [],
      }).split('\n'),
    ).toEqual([
      'Dry run on the server of localhost:5433/justus_test: nothing was dropped.',
      'would drop (idle): a_test_fresh_0123456789ab',
      'in use (left alone): (none)',
    ]);
  });

  it('reports what was dropped and what was left', () => {
    expect(formatThrowawayCleanupResult({ dropped: ['a', 'b'], inUse: ['c'] })).toBe(
      'Dropped 2 throwaway test databases: a, b; left 1 in use: c',
    );
    expect(formatThrowawayCleanupResult({ dropped: [], inUse: [] })).toBe(
      'Dropped 0 throwaway test databases: (none); left 0 in use: (none)',
    );
  });
});
