/**
 * Command-line harness for measuring the web-check scripts on a synthetic dist, in a process of
 * its own so peak RSS belongs to one check (the integration test and the card's measurements use it):
 *
 *   web-check-harness.ts generate <directory> <page count> [--plant-defects]
 *   web-check-harness.ts audit <directory>
 *   web-check-harness.ts weight <directory>
 *
 * `audit` and `weight` print one JSON line on stdout: pages, failures, elapsed milliseconds and
 * peak RSS in bytes. They use SYNTHETIC_PAGE_TYPES, so the synthetic pages classify.
 */
import { z } from 'zod';
import { auditBuiltSite } from '../../scripts/audit-dist.js';
import { listBuiltPagePaths, readBuiltSite } from '../../scripts/built-site.js';
import { checkPageWeights } from '../../scripts/check-page-weight.js';
import { runWebScript } from '../../scripts/run-web-script.js';
import { SYNTHETIC_PAGE_TYPES, writeSyntheticDist } from './synthetic-dist.js';

/** process.resourceUsage().maxRSS is in kibibytes on every platform Node supports. */
const BYTES_PER_RESOURCE_USAGE_UNIT = 1024;

export interface HarnessMeasurement {
  readonly check: 'audit' | 'weight';
  readonly pages: number;
  readonly failures: readonly { readonly relativePath: string; readonly detail: string }[];
  readonly elapsedMilliseconds: number;
  readonly peakRssBytes: number;
}

export const harnessMeasurementSchema = z.object({
  check: z.enum(['audit', 'weight']),
  pages: z.number().int().nonnegative(),
  failures: z.array(z.object({ relativePath: z.string(), detail: z.string() })),
  elapsedMilliseconds: z.number().nonnegative(),
  peakRssBytes: z.number().int().positive(),
});

const harnessArgumentsSchema = z.union([
  z.tuple([z.literal('generate'), z.string(), z.coerce.number().int().positive()]),
  z.tuple([
    z.literal('generate'),
    z.string(),
    z.coerce.number().int().positive(),
    z.literal('--plant-defects'),
  ]),
  z.tuple([z.enum(['audit', 'weight']), z.string()]),
]);

async function measure(check: 'audit' | 'weight', directory: string): Promise<HarnessMeasurement> {
  const started = performance.now();
  const site = await readBuiltSite(directory);
  const failures =
    check === 'audit'
      ? auditBuiltSite(site, SYNTHETIC_PAGE_TYPES).map(({ relativePath, check, detail }) => ({
          relativePath,
          detail: `[${check}] ${detail}`,
        }))
      : checkPageWeights(site, SYNTHETIC_PAGE_TYPES).failures;
  return {
    check,
    pages: listBuiltPagePaths(site).length,
    failures,
    elapsedMilliseconds: Math.round(performance.now() - started),
    peakRssBytes: process.resourceUsage().maxRSS * BYTES_PER_RESOURCE_USAGE_UNIT,
  };
}

const isDirectRun = process.argv[1]?.endsWith('web-check-harness.ts') === true;
if (isDirectRun) {
  runWebScript(async () => {
    const parsed = harnessArgumentsSchema.safeParse(process.argv.slice(2));
    if (!parsed.success) {
      throw new Error(
        'usage: web-check-harness.ts generate <directory> <page count> [--plant-defects] | audit <directory> | weight <directory>',
      );
    }
    const [command, directory] = parsed.data;
    if (command === 'generate') {
      const summary = await writeSyntheticDist(directory, {
        pageCount: parsed.data[2],
        plantDefects: parsed.data.length === 4,
      });
      process.stdout.write(`${JSON.stringify(summary)}\n`);
      return;
    }
    process.stdout.write(`${JSON.stringify(await measure(command, directory))}\n`);
  });
}
