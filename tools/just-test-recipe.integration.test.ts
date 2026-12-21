/**
 * M2-19: `just test` without arguments runs `node` alone first, then `web` and `web-build`
 * concurrently, prints each run under a header, and fails when any run fails; with arguments it is
 * one vitest run over every project. M2-18: in both branches it installs Playwright's Chromium
 * (`playwright_install`) before any vitest run, and stops if that fails. Drives the real `just` and
 * the real justfile with `--set vitest` and `--set playwright_install` pointing at stubs that record
 * each run and exit as told. No database, no tests run, nothing downloaded.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

const execFileAsync = promisify(execFile);
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const TIMEOUT_MS = 60_000;
/** Long enough that overlapping and back-to-back runs are told apart by their timestamps. */
const STUB_RUN_MILLIS = 400;
const PROJECTS = ['node', 'web', 'web-build'] as const;
type ProjectName = (typeof PROJECTS)[number];

/**
 * Appends `{event, args, at}` lines to STUB_LOG at start and end, prints a summary line, waits, and
 * exits with STUB_EXIT_<project> (default 0) for the project named after `--project`.
 */
const STUB_SOURCE = `
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
const project = args[args.indexOf('--project') + 1] ?? '';
const record = (event) =>
  appendFileSync(process.env.STUB_LOG, JSON.stringify({ event, args, at: Date.now() }) + '\\n');
record('start');
process.stdout.write(' Test Files  1 passed (' + (args.includes('--project') ? project : 'all') + ')\\n');
setTimeout(() => {
  record('end');
  process.exit(Number(process.env['STUB_EXIT_' + project.replace('-', '_')] ?? '0'));
}, ${STUB_RUN_MILLIS});
`;

/** Records `{event: 'install', args, at}` and exits with STUB_EXIT_install (default 0) at once. */
const INSTALL_STUB_SOURCE = `
import { appendFileSync } from 'node:fs';
appendFileSync(
  process.env.STUB_LOG,
  JSON.stringify({ event: 'install', args: process.argv.slice(2), at: Date.now() }) + '\\n',
);
process.exit(Number(process.env.STUB_EXIT_install ?? '0'));
`;

const stubRecordSchema = z.object({
  event: z.enum(['start', 'end', 'install']),
  args: z.array(z.string()),
  at: z.number(),
});
type StubRecord = z.infer<typeof stubRecordSchema>;

interface RecipeOutcome {
  readonly exitCode: number;
  readonly stdout: string;
  readonly records: readonly StubRecord[];
}

describe('just test (M2-19)', () => {
  let directory = '';
  let stubPath = '';
  let installStubPath = '';
  let runCount = 0;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'just-test-recipe-'));
    stubPath = join(directory, 'vitest-stub.mjs');
    await writeFile(stubPath, STUB_SOURCE);
    installStubPath = join(directory, 'playwright-install-stub.mjs');
    await writeFile(installStubPath, INSTALL_STUB_SOURCE);
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  async function runJustTest(
    args: readonly string[],
    exitCodes: Partial<Record<ProjectName | 'install', number>> = {},
  ): Promise<RecipeOutcome> {
    runCount += 1;
    const log = join(directory, `run-${runCount}.jsonl`);
    await writeFile(log, '');
    const env: NodeJS.ProcessEnv = { ...process.env, STUB_LOG: log };
    for (const [project, code] of Object.entries(exitCodes)) {
      env[`STUB_EXIT_${project.replace('-', '_')}`] = String(code);
    }
    let exitCode = 0;
    let stdout = '';
    try {
      ({ stdout } = await execFileAsync(
        'just',
        [
          '--set',
          'vitest',
          `node ${stubPath}`,
          '--set',
          'playwright_install',
          `node ${installStubPath} install --only-shell chromium`,
          'test',
          ...args,
        ],
        { cwd: REPO_ROOT, timeout: TIMEOUT_MS, env },
      ));
    } catch (error) {
      const failed = error as { code?: number; stdout?: string };
      exitCode = typeof failed.code === 'number' ? failed.code : -1;
      stdout = failed.stdout ?? '';
    }
    const records = (await readFile(log, 'utf8'))
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => stubRecordSchema.parse(JSON.parse(line)));
    return { exitCode, stdout, records };
  }

  const timeOf = (
    records: readonly StubRecord[],
    project: ProjectName,
    event: StubRecord['event'],
  ): number => {
    const found = records.find(
      (record) =>
        record.event === event && record.args[record.args.indexOf('--project') + 1] === project,
    );
    if (found === undefined) {
      throw new Error(`no ${event} record for project ${project}`);
    }
    return found.at;
  };

  it(
    'runs node alone first, then web and web-build together, and passes when all pass',
    async () => {
      const { exitCode, stdout, records } = await runJustTest([]);
      expect(exitCode).toBe(0);
      expect(records.filter((record) => record.event === 'start').map((r) => r.args)).toEqual(
        expect.arrayContaining(
          PROJECTS.map((project) => ['run', '--passWithNoTests', '--project', project]),
        ),
      );
      expect(records).toHaveLength(PROJECTS.length * 2 + 1);
      // M2-18: Chromium is installed once, before any vitest run.
      expect(records[0]).toMatchObject({
        event: 'install',
        args: ['install', '--only-shell', 'chromium'],
      });
      expect(records.filter((record) => record.event === 'install')).toHaveLength(1);
      const nodeEnd = timeOf(records, 'node', 'end');
      expect(timeOf(records, 'web', 'start')).toBeGreaterThanOrEqual(nodeEnd);
      expect(timeOf(records, 'web-build', 'start')).toBeGreaterThanOrEqual(nodeEnd);
      // Concurrent: each of web and web-build starts before the other ends.
      expect(timeOf(records, 'web-build', 'start')).toBeLessThan(timeOf(records, 'web', 'end'));
      expect(timeOf(records, 'web', 'start')).toBeLessThan(timeOf(records, 'web-build', 'end'));
      const headers = [
        '===== vitest --project node =====',
        '===== vitest --project web (web-build runs concurrently) =====',
        '===== vitest --project web-build =====',
      ];
      const positions = headers.map((header) => stdout.indexOf(header));
      expect(positions.every((position) => position >= 0)).toBe(true);
      expect([...positions].sort((a, b) => a - b)).toEqual(positions);
      // web-build's buffered output comes after its header, not interleaved with web's.
      expect(stdout.indexOf('Test Files  1 passed (web-build)')).toBeGreaterThan(positions[2] ?? 0);
      expect(stdout).toContain('just test: node exit 0, web exit 0, web-build exit 0');
    },
    TIMEOUT_MS,
  );

  it.each(PROJECTS)(
    'fails when %s fails, still running the other projects',
    async (failing) => {
      const { exitCode, stdout, records } = await runJustTest([], { [failing]: 1 });
      expect(exitCode).not.toBe(0);
      expect(records.filter((record) => record.event === 'end')).toHaveLength(PROJECTS.length);
      expect(records[0]?.event).toBe('install');
      const expected = PROJECTS.map((project) => `${project} exit ${project === failing ? 1 : 0}`);
      expect(stdout).toContain(`just test: ${expected.join(', ')}`);
    },
    TIMEOUT_MS,
  );

  it(
    'with arguments, makes one run over every project and passes the arguments verbatim',
    async () => {
      const file = 'packages/web/src/votes-build.integration.test.ts';
      const { exitCode, records } = await runJustTest([file, '-t', "a name; with 'quotes'"]);
      expect(exitCode).toBe(0);
      expect(records.filter((record) => record.event === 'start').map((r) => r.args)).toEqual([
        ['run', '--passWithNoTests', file, '-t', "a name; with 'quotes'"],
      ]);
      // M2-18: the install runs first in this branch too.
      expect(records.map((record) => record.event)).toEqual(['install', 'start', 'end']);
    },
    TIMEOUT_MS,
  );

  it.each([
    ['without arguments', [] as readonly string[]],
    ['with arguments', ['--project', 'web'] as readonly string[]],
  ])(
    '%s, a failed Chromium install fails the recipe before any vitest run (M2-18)',
    async (_label, args) => {
      const { exitCode, records } = await runJustTest(args, { install: 1 });
      expect(exitCode).not.toBe(0);
      expect(records.map((record) => record.event)).toEqual(['install']);
    },
    TIMEOUT_MS,
  );

  it('a11y-browser installs Chromium through the same playwright_install variable (M2-18)', async () => {
    const { stdout } = await execFileAsync('just', ['--show', 'a11y-browser'], {
      cwd: REPO_ROOT,
      timeout: TIMEOUT_MS,
    });
    expect(stdout).toMatch(/\{\{\s*playwright_install\s*\}\}/);
    expect(stdout).not.toContain('playwright install');
  });

  it(
    'with arguments, exits with the run’s own code',
    async () => {
      const { exitCode } = await runJustTest(['--project', 'web'], { web: 3 });
      expect(exitCode).toBe(3);
    },
    TIMEOUT_MS,
  );
});
