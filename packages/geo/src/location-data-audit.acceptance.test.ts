/**
 * A static audit of the "never" rules for the M1-14 code, derived from design §5.1: where a Secret
 * (an address or a matched point) may be revealed, who may log, that this package only reads, what
 * the package root exports, and that the fixture recorder cannot be handed a resident's address.
 * The design lists these as the reviewer's checks; here they run on every `just check`, so a new
 * `.reveal()` or a new logging call has to be a conscious change to this file.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GEOCODER_BENCHMARKS } from './index.js';

const SOURCE_DIRECTORY = fileURLToPath(new URL('.', import.meta.url));
const REPOSITORY_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** Source with its comments blanked, so prose about `.reveal()` or a logger is not counted as a call. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function listSourceFiles(directory: string): ReadonlyArray<string> {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'fixtures' || entry.name === 'testing' ? [] : listSourceFiles(path);
    }
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

function listAllTypeScriptFiles(directory: string): ReadonlyArray<string> {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'fixtures' ? [] : listAllTypeScriptFiles(path);
    }
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

/** The text between the parentheses of the call that opens at `openIndex` (the index of its "("). */
function callArguments(code: string, openIndex: number): string {
  let depth = 0;
  for (let index = openIndex; index < code.length; index += 1) {
    if (code[index] === '(') {
      depth += 1;
    } else if (code[index] === ')') {
      depth -= 1;
      if (depth === 0) {
        return code.slice(openIndex + 1, index);
      }
    }
  }
  return code.slice(openIndex + 1);
}

/** Production source: every `.ts` under src/ except tests, `testing/` and recorded fixtures. */
const PRODUCTION_FILES = listSourceFiles(SOURCE_DIRECTORY).map((path) => ({
  path: relative(SOURCE_DIRECTORY, path),
  code: withoutComments(readFileSync(path, 'utf8')),
}));

function occurrencesOf(pattern: RegExp): ReadonlyMap<string, ReadonlyArray<string>> {
  return new Map(
    PRODUCTION_FILES.flatMap(({ path, code }) => {
      const found = [...code.matchAll(pattern)].map((match) => match[0]);
      return found.length === 0 ? [] : [[path, found] as const];
    }),
  );
}

describe('where a Secret may be revealed (design §5.1 item 5)', () => {
  it('reveals only in the three URL builders, the report renderer, the ZIP check and the database URL', () => {
    const reveals = occurrencesOf(/[A-Za-z_][\w.]*\.reveal\(\)/g);
    expect(
      Object.fromEntries([...reveals].map(([path, found]) => [path, found.toSorted()])),
    ).toEqual({
      'census/geocoder-client.ts': [
        'address.reveal()',
        'address.reveal()',
        'point.x.reveal()',
        'point.y.reveal()',
      ],
      'command/render-lookup-report.ts': [
        'resolution.matchedAddress.reveal()',
        'resolution.matchedAddress.reveal()',
      ],
      'cli.ts': ['env.DATABASE_URL.reveal()'],
      // M2-09: compares the typed ZIP with the matched one and returns only a vocabulary word.
      'lookup/zip-correction.ts': ['matched.reveal()', 'typed.reveal()'],
    });
  });

  it('never reads a Secret by another route: no label, no property poking, no JSON round trip of one', () => {
    for (const { path, code } of PRODUCTION_FILES) {
      expect(code, path).not.toMatch(
        /Object\.getOwnPropertySymbols|\.valueOf\(\)\.reveal|Reflect\.ownKeys/,
      );
    }
  });
});

describe('who may log or print (design §5.1 items 6 and 7)', () => {
  it('only the lookup command calls a logger, at info and error, and nothing else logs', () => {
    const calls = occurrencesOf(/\b(?:logger|log)\.(?:trace|debug|info|warn|error|fatal)\(/g);
    expect([...calls.keys()]).toEqual(['command/run-lookup-command.ts']);
    expect([...(calls.get('command/run-lookup-command.ts') ?? [])].toSorted()).toEqual([
      'logger.error(',
      'logger.info(',
      'logger.info(',
    ]);
  });

  it('prints with stdout and stderr writers and console.error only: never console.log or console.info', () => {
    const consoleCalls = occurrencesOf(/\bconsole\.\w+\(/g);
    expect(Object.fromEntries(consoleCalls)).toEqual({ 'cli.ts': ['console.error('] });
  });
});

describe('nothing but the opt-in canary can reach the real Census (the address must never leave by accident)', () => {
  const allFiles = listAllTypeScriptFiles(SOURCE_DIRECTORY).map((path) => ({
    path: relative(SOURCE_DIRECTORY, path),
    code: withoutComments(readFileSync(path, 'utf8')),
  }));
  const CANARY = 'census/geocoder-client.live.test.ts';
  const LOOPBACK_PROBE = 'census/transport-error-shape.acceptance.test.ts';
  const testSupportAndTests = allFiles.filter(
    ({ path }) => path.endsWith('.test.ts') || path.startsWith('testing/'),
  );

  it('builds every HTTP client in a test or test helper over a fetch it was given', () => {
    const unguarded: string[] = [];
    for (const { path, code } of testSupportAndTests) {
      for (const match of code.matchAll(/createHttpClient\(/g)) {
        const argumentsText = callArguments(code, match.index + match[0].length - 1);
        if (!/\bfetch\b/.test(argumentsText) && path !== CANARY) {
          unguarded.push(path);
        }
      }
    }
    expect(unguarded).toEqual([]);
  });

  it('calls the global fetch from the canary alone, and from the loopback probe, which dials 127.0.0.1 only', () => {
    const callers = testSupportAndTests
      .filter(({ code }) => /globalThis\.fetch|\bglobal\.fetch|\bwindow\.fetch/.test(code))
      .map(({ path }) => path)
      .filter((path) => path !== 'location-data-audit.acceptance.test.ts');
    expect(callers.toSorted()).toEqual([CANARY, LOOPBACK_PROBE].toSorted());
  });

  it('keeps the loopback probe on loopback: it names no other host', () => {
    const probe = allFiles.find(({ path }) => path === LOOPBACK_PROBE);
    expect(probe?.code).toContain('http://127.0.0.1:');
    expect(probe?.code).not.toMatch(/https?:\/\/(?!127\.0\.0\.1)[\w.-]+/);
  });

  it('gates the canary behind LIVE_GEOCODER_TESTS=1', () => {
    const canary = allFiles.find(({ path }) => path === CANARY);
    expect(canary?.code).toMatch(/describe\.runIf\(LIVE_GEOCODER_TESTS_ENABLED\)/);
    expect(canary?.code).toMatch(/process\.env\[?['".]?LIVE_GEOCODER_TESTS['"]?\]?\s*===\s*'1'/);
  });

  it('imports the fixture recorder nowhere: it records from the live Census the moment it is imported', () => {
    const importers = allFiles
      .filter(({ code }) => /(?:from\s+|import\(\s*)['"][^'"]*record-geocoder-fixtures/.test(code))
      .map(({ path }) => path);
    expect(importers).toEqual([]);
  });

  it('keeps test support out of production code', () => {
    const importers = PRODUCTION_FILES.filter(({ code }) =>
      /(?:from\s+|import\(\s*)['"][^'"]*\/testing\//.test(code),
    ).map(({ path }) => path);
    expect(importers).toEqual([]);
  });
});

describe('what the lookup command may put in a log field (design §3.8, AC3)', () => {
  const command = PRODUCTION_FILES.find(({ path }) => path === 'command/run-lookup-command.ts');

  it('never names a matched address, a point, coordinates or a reveal: it logs outcomes, benchmarks, codes and counts', () => {
    expect(command).toBeDefined();
    expect(command?.code).not.toMatch(/matchedAddress|\.point\b|coordinates|MatchedPoint|reveal/);
  });

  it('builds its log fields from the miss itself and from four resolved facts, and nothing else', () => {
    const fields = command?.code.match(/function resolvedLogFields[\s\S]*?\n}\n/)?.[0] ?? '';
    const keys = [...fields.matchAll(/^\s{4}(\w+):/gm)].map((match) => match[1]);
    expect(keys).toEqual([
      'outcome',
      'benchmark',
      'districtCodes',
      'congressNumber',
      'legislatorCount',
      'rosterComplete',
    ]);
  });
});

describe('this package only reads (design §5.1 item 6)', () => {
  it('has no insert, update, delete, upsert, transaction or raw execute outside testing/', () => {
    const writes = occurrencesOf(
      /\.(?:insert|update|delete|execute|transaction|onConflictDoUpdate|onConflictDoNothing)\(/g,
    );
    expect(Object.fromEntries(writes)).toEqual({});
  });

  it('contains no SQL that deletes rows, truncates a table or drops one: no legislator is ever removed here', () => {
    for (const { path, code } of PRODUCTION_FILES) {
      expect(code, path).not.toMatch(/\bdelete\s+from\b|\btruncate\b|\bdrop\s+table\b/i);
    }
  });
});

describe('what the package root exports (design §3.9)', () => {
  it('exports the benchmark vocabulary', async () => {
    const root = await import('./index.js');
    expect([...GEOCODER_BENCHMARKS]).toEqual(['current', 'census2020']);
    expect(Object.keys(root)).toContain('GEOCODER_BENCHMARKS');
  });

  it('keeps the point, the location lookup and the cascade executor inside the package', async () => {
    const root = await import('./index.js');
    const exported = new Set(Object.keys(root));
    for (const hidden of [
      'locateAddress',
      'lookUpDistrictGeographiesAtPoint',
      'buildLocationsUrl',
      'buildPointGeographiesUrl',
      'buildGeocoderUrl',
      'geocodeAddress',
      'resolveDistrictsForAddress',
      'resolveDistrictsAtPoint',
      'resolveDistricts',
      'planAfterCurrentGeocode',
      'planAfterFallbackLocation',
      'locationsResponseSchema',
      'pointGeographiesResponseSchema',
      'geocoderResponseSchema',
      'MATCHED_POINT_X_SECRET_LABEL',
      'MATCHED_POINT_Y_SECRET_LABEL',
      'CASCADE_BENCHMARKS',
      'FALLBACK_BENCHMARK',
    ]) {
      expect(exported.has(hidden), hidden).toBe(false);
    }
  });

  it('does not even name the point types in the root: no MatchedPoint, no LocatedAddressMatch', () => {
    const rootSource = readFileSync(join(SOURCE_DIRECTORY, 'index.ts'), 'utf8');
    for (const name of [
      'MatchedPoint',
      'LocatedAddressMatch',
      'LocationsResponse',
      'PointGeographies',
    ]) {
      expect(rootSource, name).not.toContain(name);
    }
  });
});

describe('the fixture recorder cannot be handed a resident’s address', () => {
  const recorder = readFileSync(
    join(SOURCE_DIRECTORY, 'testing', 'record-geocoder-fixtures.ts'),
    'utf8',
  );

  it('refuses arguments rather than reading them, and takes no environment and no input stream', () => {
    const code = withoutComments(recorder);
    // The one use of argv is the guard that turns any argument away before a request is made.
    expect([...code.matchAll(/process\.argv[\w.[\]]*/g)].map((match) => match[0])).toEqual([
      'process.argv.length',
    ]);
    expect(code).toMatch(/process\.argv\.length > 2\)\s*\{[^}]*return 2;/);
    for (const forbidden of ['process.env', 'process.stdin', 'readline', 'prompt(', 'commander']) {
      expect(code, forbidden).not.toContain(forbidden);
    }
  });

  it('records only the constant lists of public buildings and the invented address', () => {
    expect(recorder).toContain('GEOCODER_FIXTURE_ADDRESSES');
    expect(recorder).toContain('FALLBACK_PATH_FIXTURES');
  });
});

describe('the lookup recipe still keeps the address out of the terminal', () => {
  it('prefixes the lookup recipe with @, so just does not echo the command line', () => {
    const justfile = readFileSync(join(REPOSITORY_ROOT, 'justfile'), 'utf8');
    expect(justfile).toMatch(
      /^lookup \*ARGS:\n\s+@\{\{node_ts\}\} packages\/geo\/src\/cli\.ts "\$@"$/m,
    );
  });
});
