/**
 * M1-08 AC7 (tester): the consolidation is complete and the public surface is the documented one.
 * Derived from the card and design §1.4 / §3.7 / §8.4, not from the implementation's own tests:
 * no M1-08 to-do marker is left, the deleted support directories and files are gone and nothing imports
 * them, each cross-source definition exists exactly once, and `index.ts` exports exactly §3.7.
 * Reads source files only: no database, no network.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SOURCE_ROOT = fileURLToPath(new URL('.', import.meta.url));

interface SourceFile {
  /** Path relative to packages/ingest/src. */
  readonly path: string;
  readonly text: string;
  readonly isTest: boolean;
}

function listFiles(directory: string): readonly string[] {
  return readdirSync(directory).flatMap((name) => {
    const full = join(directory, name);
    if (name === 'node_modules' || name === 'dist') {
      return [];
    }
    return statSync(full).isDirectory() ? listFiles(full) : [full];
  });
}

const SOURCE_FILES: readonly SourceFile[] = listFiles(SOURCE_ROOT)
  .filter((file) => file.endsWith('.ts'))
  .map((file) => ({
    path: relative(SOURCE_ROOT, file),
    text: readFileSync(file, 'utf8'),
    isTest: /\.test\.ts$/.test(file),
  }));

/** Built from pieces so this file never matches its own search. */
const TODO_MARKER = ['TODO', '(M1-08)'].join('');

function nonTestFiles(): readonly SourceFile[] {
  return SOURCE_FILES.filter((file) => !file.isTest);
}

/** The file's code with block and line comments removed (a comment may name a deleted thing). */
function codeOf(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

function filesContaining(
  needle: string | RegExp,
  files: readonly SourceFile[],
  options: { readonly ignoreComments?: boolean } = {},
): readonly string[] {
  return files
    .filter((file) => {
      const text = options.ignoreComments === true ? codeOf(file.text) : file.text;
      return typeof needle === 'string' ? text.includes(needle) : needle.test(text);
    })
    .map((file) => file.path)
    .toSorted();
}

describe('consolidation (card AC7, design §1.4)', () => {
  it('leaves no M1-08 to-do marker anywhere under packages/ingest/src', () => {
    // This file builds the marker from pieces, but it is skipped anyway: it names it in prose.
    const others = SOURCE_FILES.filter((file) => file.path !== 'consolidation.acceptance.test.ts');
    expect(filesContaining(TODO_MARKER, others)).toEqual([]);
  });

  it('deletes the two support directories and the other consolidated files', () => {
    const paths = new Set(SOURCE_FILES.map((file) => file.path));
    const under = (prefix: string): readonly string[] =>
      [...paths].filter((path) => path.startsWith(prefix)).toSorted();
    expect(under('federal/senate/support/')).toEqual([]);
    expect(under('indiana/support/')).toEqual([]);
    for (const deleted of [
      'federal/senate/step-report.ts',
      'indiana/command/bills-watermark.ts',
      'indiana/command/bills-watermark.test.ts',
    ]) {
      expect(paths.has(deleted), deleted).toBe(false);
    }
  });

  it('does not import anything from a deleted module, nor mention the deleted stub', () => {
    const importOfDeleted =
      /from\s+'[^']*(?:\/support\/|step-report\.js|bills-watermark\.js|ingest-run-log\.js)[^']*'/;
    expect(filesContaining(importOfDeleted, SOURCE_FILES, { ignoreComments: true })).toEqual([]);
    const otherFiles = SOURCE_FILES.filter(
      (file) => file.path !== 'consolidation.acceptance.test.ts',
    );
    for (const removedName of [
      'notWiredSenateVotesStep',
      'SENATE_VOTES_NOT_WIRED_MESSAGE',
      'INGEST_PACKAGE_NAME',
      'foldBillsWatermark',
    ]) {
      expect(
        filesContaining(removedName, otherFiles, { ignoreComments: true }),
        removedName,
      ).toEqual([]);
    }
  });

  it('defines each cross-source constant exactly once (design §8.4)', () => {
    const definitions = (pattern: RegExp): readonly string[] =>
      filesContaining(pattern, nonTestFiles());
    expect(definitions(/export const DRY_RUN_SESSION_ID\b/)).toEqual(['common/dry-run.ts']);
    expect(definitions(/export const TRACKED_STATE_CODE\b/)).toEqual(['common/tracked-state.ts']);
    expect(definitions(/export const BIOGUIDE_ID_PATTERN\b/)).toEqual([
      'federal/identifier-patterns.ts',
    ]);
    expect(definitions(/export const LIS_MEMBER_ID_PATTERN\b/)).toEqual([
      'federal/identifier-patterns.ts',
    ]);
    expect(definitions(/export const MOTION_KINDS\b/)).toEqual(['common/motion-kind.ts']);
    expect(definitions(/export function canonicalJson\b/)).toEqual(['common/content-hash.ts']);
    expect(definitions(/export const (?:MAX_WATERMARK_HOLD_AGE_MS)\b/)).toEqual([
      'common/watermark.ts',
    ]);
  });

  it('writes the nil UUID of the dry-run session in one non-test file only', () => {
    const nilUuid = '00000000-0000-0000-0000-000000000000';
    expect(filesContaining(nilUuid, nonTestFiles())).toEqual(['common/dry-run.ts']);
  });

  it('keeps one run-error formatter and one item-failure log message', () => {
    const files = nonTestFiles();
    expect(filesContaining(/function (?:formatRunError|describeRunError)\b/, files)).toEqual([]);
    expect(filesContaining(/export function describeErrorForRun\b/, files)).toEqual([
      'common/errors.ts',
    ]);
    expect(filesContaining(/'ingest item failed'/, files)).toEqual(['common/process-item.ts']);
  });

  it('keeps cli.ts out of the public surface (its direct-run guard must not fire in importers)', () => {
    const indexText = SOURCE_FILES.find((file) => file.path === 'index.ts')?.text ?? '';
    expect(indexText).not.toMatch(/from\s+'\.\/cli\.js'/);
  });

  it('wires the production Senate step as the federal command default', () => {
    const federalCommand = SOURCE_FILES.find((file) => file.path === 'commands/federal.ts')?.text;
    expect(federalCommand).toContain("from '../federal/senate/senate-votes-federal-step.js'");
    expect(federalCommand).toContain('overrides.senateVotesStep ?? productionSenateVotesStep');
  });
});

describe('public surface (design §3.7)', () => {
  /** The design's export list, copied from the document. */
  const DOCUMENTED_RUNTIME_EXPORTS = [
    'runFederalCommand',
    'runIndianaCommand',
    'QA_EXIT_CODES',
    'runQaCommand',
    'FEDERAL_EXIT_CODES',
    'INDIANA_EXIT_CODES',
    'collectQaReport',
    'evaluateQaChecks',
    'renderQaReport',
    'QA_CHECK_IDS',
    'QA_REPORT_SCHEMA_VERSION',
    'INGEST_ERROR_CODES',
    'IngestAlreadyRunningError',
    'NoTrackedMembersError',
    'SourceDataError',
    'SourceUnavailableError',
    'MOTION_KINDS',
  ] as const;

  it('exports exactly the documented names, each defined', async () => {
    const surface = await import('./index.js');
    expect(Object.keys(surface).toSorted()).toEqual([...DOCUMENTED_RUNTIME_EXPORTS].toSorted());
    for (const name of DOCUMENTED_RUNTIME_EXPORTS) {
      expect(Reflect.get(surface, name), name).toBeDefined();
    }
  });

  it('exposes the exit-code tables the design lists (federal 0/1/2/3, Indiana 0/1/75, qa 0/1/2/3)', async () => {
    const surface = await import('./index.js');
    expect(surface.FEDERAL_EXIT_CODES).toEqual({
      ok: 0,
      stepFailed: 1,
      invalidUsage: 2,
      completedWithItemFailures: 3,
    });
    expect(surface.INDIANA_EXIT_CODES).toEqual({ success: 0, failure: 1, retryLater: 75 });
    expect(surface.QA_EXIT_CODES).toEqual({ ok: 0, failure: 1, invalidUsage: 2, checksFailed: 3 });
  });

  it('keeps the motion-kind vocabulary of schema.md (eight kinds, conference_report included)', async () => {
    const { MOTION_KINDS } = await import('./index.js');
    expect([...MOTION_KINDS]).toEqual([
      'passage',
      'amendment',
      'cloture',
      'concurrence',
      'conference_report',
      'nomination',
      'procedural',
      'other',
    ]);
  });

  it('lists the 19 QA checks of §3.6 in report order, plus the two of M2-11 §7.1, the one of M2-14, the two of M2-18 and the one of M2-17', async () => {
    const { QA_CHECK_IDS, QA_REPORT_SCHEMA_VERSION } = await import('./index.js');
    expect(QA_REPORT_SCHEMA_VERSION).toBe(1);
    expect([...QA_CHECK_IDS]).toEqual([
      'latest-runs-succeeded',
      'no-stale-running-runs',
      'failed-items',
      'expired-watermark-holds',
      'indiana-roster',
      'indiana-votes-have-positions',
      'indiana-voters-resolved',
      'indiana-voter-name-concentration',
      'indiana-voter-chamber-mismatch',
      'indiana-open-first-term-seating',
      'indiana-sponsors-resolved',
      'indiana-digest-coverage',
      'presiding-officer',
      'indiana-votes-moved',
      'votes-without-bills',
      'federal-delegation',
      'federal-people-resolved',
      'federal-delegation-positions',
      'federal-partial-bills',
      'federal-detail-pending',
      'clerk-sourced-votes',
      'house-vote-tallies',
      'identifier-conflicts',
      'latest-action-drift',
      'summaries-official-only',
    ]);
  });
});

describe('M2-11 AC3: no generated text anywhere in the pipeline', () => {
  const REPOSITORY_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
  /** LLM SDKs: none may be a dependency of any workspace package (official text only at launch). */
  const LLM_SDK_PATTERN = /^(@anthropic-ai\/|openai$|@google\/generative-ai$|@ai-sdk\/|ai$)/;

  function manifests(): readonly { readonly path: string; readonly dependencies: string[] }[] {
    const packagesDirectory = join(REPOSITORY_ROOT, 'packages');
    const paths = [
      join(REPOSITORY_ROOT, 'package.json'),
      ...readdirSync(packagesDirectory)
        .map((name) => join(packagesDirectory, name, 'package.json'))
        .filter((path) => existsSync(path)),
    ];
    return paths.map((path) => {
      const manifest: unknown = JSON.parse(readFileSync(path, 'utf8'));
      const sections = [
        'dependencies',
        'devDependencies',
        'optionalDependencies',
        'peerDependencies',
      ];
      const dependencies = sections.flatMap((section) => {
        const value =
          typeof manifest === 'object' && manifest !== null && section in manifest
            ? (manifest as Record<string, unknown>)[section]
            : undefined;
        return typeof value === 'object' && value !== null ? Object.keys(value) : [];
      });
      return { path: relative(REPOSITORY_ROOT, path), dependencies };
    });
  }

  it('no workspace package.json depends on an LLM SDK (@anthropic-ai/sdk included)', () => {
    const found = manifests().flatMap((manifest) =>
      manifest.dependencies
        .filter((name) => LLM_SDK_PATTERN.test(name))
        .map((name) => `${manifest.path}: ${name}`),
    );
    expect(manifests().length).toBeGreaterThan(1);
    expect(found).toEqual([]);
  });
});
