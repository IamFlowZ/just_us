/**
 * M2-16: the dist audit and the weight check over a synthetic 2,000-page dist, each in a child
 * process with Node's default heap, finding exactly the planted defects within a memory bound.
 * Before M2-16 both ran out of heap on this dist (audit after 99 s, weight after 60 s). Also covers
 * the directory-backed BuiltSite and the batched html-validate runner. Needs no database.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PLANTED_DEAD_LINK_TARGET,
  PLANTED_DEFECT_PAGES,
  writeSyntheticDist,
} from '../src/testing/synthetic-dist.js';
import {
  type HarnessMeasurement,
  harnessMeasurementSchema,
} from '../src/testing/web-check-harness.js';
import { readBuiltSite, readText } from './built-site.js';

const execFileAsync = promisify(execFile);
const WEB_PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const HARNESS = join(WEB_PACKAGE_ROOT, 'src', 'testing', 'web-check-harness.ts');
const VALIDATE_HTML = join(WEB_PACKAGE_ROOT, 'scripts', 'validate-html.ts');
const SYNTHETIC_PAGE_COUNT = 2_000;
/** Measured 140 to 200 MiB (M2-16); the old scripts exceeded the ~2 GiB default heap here. */
const PEAK_RSS_LIMIT_BYTES = 512 * 1024 * 1024;
/** Seconds when idle; generous because other worktrees load the laptop during `just check`. */
const CHECK_TIMEOUT_MILLIS = 180_000;

/** Runs a TypeScript script in a fresh Node with the default heap (no inherited NODE_OPTIONS). */
async function runTypeScript(
  script: string,
  args: readonly string[],
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  const { NODE_OPTIONS: _ignored, ...environment } = process.env;
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['--conditions=development', '--import', 'tsx', script, ...args],
      { cwd: WEB_PACKAGE_ROOT, env: environment, maxBuffer: 64 * 1024 * 1024 },
    );
    return { exitCode: 0, stdout, stderr };
  } catch (error: unknown) {
    const failed = error as { code?: unknown; stdout?: string; stderr?: string };
    if (typeof failed.code !== 'number') {
      throw error;
    }
    return { exitCode: failed.code, stdout: failed.stdout ?? '', stderr: failed.stderr ?? '' };
  }
}

async function measure(check: 'audit' | 'weight', directory: string): Promise<HarnessMeasurement> {
  const { exitCode, stdout, stderr } = await runTypeScript(HARNESS, [check, directory]);
  expect(exitCode, stderr).toBe(0);
  return harnessMeasurementSchema.parse(JSON.parse(stdout));
}

describe('web checks at full-site scale (M2-16)', () => {
  let scratch = '';
  let largeDist = '';

  beforeAll(async () => {
    scratch = await mkdtemp(join(tmpdir(), 'just-us-web-checks-'));
    largeDist = join(scratch, 'large');
    const summary = await writeSyntheticDist(largeDist, {
      pageCount: SYNTHETIC_PAGE_COUNT,
      plantDefects: true,
    });
    expect(summary.pageCount).toBe(SYNTHETIC_PAGE_COUNT);
  }, CHECK_TIMEOUT_MILLIS);

  afterAll(async () => {
    if (scratch !== '') {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it(
    'the audit finds exactly the planted script and dead link, within the memory bound',
    async () => {
      const result = await measure('audit', largeDist);
      expect(result.pages).toBe(SYNTHETIC_PAGE_COUNT);
      expect(result.failures).toEqual([
        {
          relativePath: PLANTED_DEFECT_PAGES.scriptOnStaticPage,
          detail:
            '[javascript-on-static-page] 1 <script> element(s) on a page type without JavaScript',
        },
        {
          relativePath: PLANTED_DEFECT_PAGES.deadInternalLink,
          detail: `[broken-internal-link] ${PLANTED_DEAD_LINK_TARGET} resolves to no built file`,
        },
      ]);
      expect(result.peakRssBytes).toBeLessThan(PEAK_RSS_LIMIT_BYTES);
    },
    CHECK_TIMEOUT_MILLIS,
  );

  it(
    'the weight check fails exactly the planted over-budget page, within the memory bound',
    async () => {
      const result = await measure('weight', largeDist);
      expect(result.pages).toBe(SYNTHETIC_PAGE_COUNT);
      expect(result.failures).toEqual([
        {
          relativePath: PLANTED_DEFECT_PAGES.overBudgetPage,
          detail: expect.stringMatching(/^document \d+ B gzip > 61440 B budget \(bill\)$/),
        },
      ]);
      expect(result.peakRssBytes).toBeLessThan(PEAK_RSS_LIMIT_BYTES);
    },
    CHECK_TIMEOUT_MILLIS,
  );

  it('readBuiltSite lists files up front and reads them on demand, caching assets only', async () => {
    const directory = join(scratch, 'lazy');
    await writeSyntheticDist(directory, { pageCount: 10 });
    const site = await readBuiltSite(directory);
    const keys = [...site.files.keys()];
    expect(keys).toEqual([...keys].sort());
    expect(site.files.size).toBe(keys.length);
    expect(site.files.has('index.html')).toBe(true);
    expect(site.files.get('nowhere.html')).toBeUndefined();

    const stylesheet = keys.find((key) => key.endsWith('.css')) ?? '';
    const firstCss = readText(site, stylesheet);
    expect(readText(site, 'index.html')).toContain('<main id="main-content"');
    await writeFile(join(directory, 'index.html'), 'changed page');
    await writeFile(join(directory, stylesheet), 'changed css');
    expect(readText(site, 'index.html')).toBe('changed page');
    expect(readText(site, stylesheet)).toBe(firstCss);
    expect([...site.files.entries()].map(([path]) => path)).toEqual(keys);
  });

  it(
    'html-validate runs batched with the package config, long-title included',
    async () => {
      const directory = join(scratch, 'validate');
      await writeSyntheticDist(directory, { pageCount: 30 });
      const clean = await runTypeScript(VALIDATE_HTML, [directory]);
      expect(clean.exitCode, clean.stderr).toBe(0);
      expect(clean.stderr).toContain('html-validate: 30 page(s) pass');

      const longTitle = 'A roll call on a motion whose question runs well past seventy characters';
      await writeFile(
        join(directory, 'long-title.html'),
        `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${longTitle}</title></head><body><main><h1>x</h1></main></body></html>`,
      );
      const failing = await runTypeScript(VALIDATE_HTML, [directory]);
      expect(failing.exitCode).toBe(1);
      expect(failing.stderr).toContain('long-title');
      expect(failing.stderr).toContain('long-title.html');
    },
    CHECK_TIMEOUT_MILLIS,
  );
  const pageWithTitle = (title: string): string =>
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>x</h1></main></body></html>`;
  const LONG_TITLE = 'A roll call on a motion whose question runs well past seventy characters';

  it(
    'html-validate checks a page whose path has glob metacharacters, not a look-alike',
    async () => {
      const directory = join(scratch, 'glob-paths');
      // Unescaped, the glob 'bills/hb[1]/index.html' matches only bills/hb1/index.html, so the
      // failing page would be skipped and the batch would pass.
      const pages = {
        'bills/hb1/index.html': pageWithTitle('Fine'),
        'bills/hb[1]/index.html': pageWithTitle(LONG_TITLE),
        'votes/a{b,c}/index.html': pageWithTitle('Fine'),
        'votes/q?x*/index.html': pageWithTitle('Fine'),
        'votes/a,b/index.html': pageWithTitle('Fine'),
      };
      for (const [path, html] of Object.entries(pages)) {
        await mkdir(join(directory, path, '..'), { recursive: true });
        await writeFile(join(directory, path), html);
      }
      const failing = await runTypeScript(VALIDATE_HTML, [directory]);
      expect(failing.exitCode).toBe(1);
      expect(failing.stderr).toContain('bills/hb[1]/index.html');
      expect(failing.stderr).toContain('long-title');

      await writeFile(join(directory, 'bills/hb[1]/index.html'), pageWithTitle('Fine'));
      const passing = await runTypeScript(VALIDATE_HTML, [directory]);
      expect(passing.exitCode, passing.stderr).toBe(0);
      expect(passing.stderr).toContain('html-validate: 5 page(s) pass');
    },
    CHECK_TIMEOUT_MILLIS,
  );

  it(
    'html-validate fails loudly, naming the path, when a path cannot be globbed exactly',
    async () => {
      const directory = join(scratch, 'glob-collision');
      // The escaped glob for 'a{b,c}' is 'a[{]b?c[}]', which also matches 'a{bxc}'.
      for (const path of ['votes/a{b,c}/index.html', 'votes/a{bxc}/index.html']) {
        await mkdir(join(directory, path, '..'), { recursive: true });
        await writeFile(join(directory, path), pageWithTitle('Fine'));
      }
      const result = await runTypeScript(VALIDATE_HTML, [directory]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('cannot be passed to the CLI as a glob');
      expect(result.stderr).toContain('  votes/a{b,c}/index.html');
    },
    CHECK_TIMEOUT_MILLIS,
  );

  it(
    'html-validate prints at most the first 200 lines of a failing batch report',
    async () => {
      const directory = join(scratch, 'long-report');
      await mkdir(directory, { recursive: true });
      for (let index = 0; index < 120; index += 1) {
        await writeFile(join(directory, `page-${index}.html`), pageWithTitle(LONG_TITLE));
      }
      const result = await runTypeScript(VALIDATE_HTML, [directory]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toMatch(/… and \d+ more lines/);
      const reportLines = result.stderr.trimEnd().split('\n');
      // The batch heading, 200 report lines, the "and K more" line and the summary.
      expect(reportLines).toHaveLength(203);
      expect(reportLines.at(-1)).toBe('html-validate: 1 of 1 batch(es) failed over 120 page(s)');
    },
    CHECK_TIMEOUT_MILLIS,
  );
});
