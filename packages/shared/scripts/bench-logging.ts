/**
 * `just bench-logging`: the wall-clock cost of the log redaction safety net on the worst cases from
 * M1-03 and M1-11, printed as a table against the absolute budgets the tests used to assert (M2-20).
 * The tests now assert linear work in counted operations and calibrated relative time, which hold on
 * any machine under any load; this script keeps the milliseconds observable. It measures only: it is
 * not part of `just check`, and it exits 0 whatever it finds (run it on a quiet machine).
 *
 * Each row is the fastest of {@link TIMED_RUNS} wall-clock runs, next to the ratio the tests check:
 * the work's CPU time over that of a linear calibration pass over an input of the same length.
 */

import { createLogger } from '../src/logging/create-logger.js';
import { scrubStreetAddresses } from '../src/logging/redaction.js';
import { normalisedViews } from '../src/logging/text-normalisation.js';
import {
  CALIBRATED_TIME_FACTOR,
  timeAgainstLinearCalibration,
} from '../src/testing/calibrated-linear-time.js';

/** Runs per row: the fastest is the cost of the work, not of whatever else the machine was doing. */
const TIMED_RUNS = 5;
const KIBIBYTE = 1_024;
const QUARTER_MEBIBYTE = 256 * KIBIBYTE;

/** The former budgets, in milliseconds, by the test that asserted them. */
const FORMER_BUDGET_MS = {
  normalisation: 100,
  quarterMebibyteLine: 100,
  adversarialScan: 2_000,
  roundTwoDefect: 200,
  sameTextKeys: 200,
} as const;

/** One measured case. */
interface BenchCase {
  readonly name: string;
  /** The test file the former budget lived in. */
  readonly formerTest: string;
  readonly formerBudgetMs: number;
  readonly inputLength: number;
  readonly run: () => unknown;
}

/** One printed row. */
interface BenchRow {
  readonly benchCase: BenchCase;
  /** Wall clock, the measure the former budgets used. */
  readonly fastestMs: number;
  /** CPU time over one calibration pass's, the measure the tests now bound. */
  readonly calibrationRatio: number;
}

/** `text` cut to a quarter mebibyte. */
function quarterMebibyteOf(text: string): string {
  return text.slice(0, QUARTER_MEBIBYTE);
}

/** `text` repeated until it is at least `length` code units long. */
function repeatedTo(text: string, length: number): string {
  return text.repeat(Math.ceil(length / text.length));
}

function normalisationCases(): readonly BenchCase[] {
  const filler =
    'Processed HB 1001 - roll call 119-2-00244 recorded 57-41; GEOID 18097; ' +
    'ingest federal:bills:119 at 2026-09-26T00:00:00Z. 200 W Washington St, Indianapolis. ';
  const mixed = repeatedTo(filler, QUARTER_MEBIBYTE);
  const shapes: readonly (readonly [string, string])[] = [
    ['a run of backslashes', '\\'.repeat(QUARTER_MEBIBYTE)],
    ['backslash runs ending in a letter', `${'\\'.repeat(8_191)}x`.repeat(32)],
    ['JSON escapes only', '\\n'.repeat(QUARTER_MEBIBYTE / 2)],
    ['an unterminated reference', `&${'a'.repeat(QUARTER_MEBIBYTE - 1)}`],
    ['unterminated numeric references', quarterMebibyteOf(`&#${'1'.repeat(30)}`.repeat(8_192))],
    ['invalid UTF-8 escapes', '%C3'.repeat(QUARTER_MEBIBYTE / 4)],
    ['percent-encoded', quarterMebibyteOf(encodeURIComponent(mixed))],
    ['twice percent-encoded', quarterMebibyteOf(encodeURIComponent(encodeURIComponent(mixed)))],
    ['&amp;nbsp; for every space', quarterMebibyteOf(mixed.replaceAll(' ', '&amp;nbsp;'))],
    ['JSON-escaped line breaks', quarterMebibyteOf(mixed.replaceAll(' ', '\\n'))],
  ];
  return shapes.map(([shape, text]) => ({
    name: `normalise: ${shape}`,
    formerTest: 'text-normalisation.test.ts',
    formerBudgetMs: FORMER_BUDGET_MS.normalisation,
    inputLength: text.length,
    run: () => normalisedViews(text),
  }));
}

function scrubCases(): readonly BenchCase[] {
  const noise =
    'Processed HB 1001 - roll call 119-2-00244 recorded 57-41; district IN-CD-07; GEOID 18097; ' +
    'ingest federal:bills:119 at 2026-09-26T00:00:00Z. ';
  const address = '200 W Washington St, Indianapolis, IN 46204. ';
  const line = repeatedTo(`${noise.repeat(9)}${address}`, QUARTER_MEBIBYTE);
  const encodings: readonly (readonly [string, string])[] = [
    ['percent-encoded', encodeURIComponent(line)],
    ['form-encoded', line.replaceAll(' ', '+')],
    ['&nbsp;-spaced', line.replaceAll(' ', '&nbsp;')],
    ['%u0020-spaced', line.replaceAll(' ', '%u0020')],
    ['twice-serialised', JSON.stringify(line.replaceAll('. ', '.\n'))],
  ];
  return encodings.map(([encoding, encoded]) => {
    const text = quarterMebibyteOf(encoded);
    return {
      name: `scrub 256 KiB: ${encoding}`,
      formerTest: 'redaction.test.ts',
      formerBudgetMs: FORMER_BUDGET_MS.quarterMebibyteLine,
      inputLength: text.length,
      run: () => scrubStreetAddresses(text),
    };
  });
}

function adversarialCases(): readonly BenchCase[] {
  const shapeLength = 8 * KIBIBYTE;
  const adversarialOf = (shapes: readonly string[]): string =>
    shapes.map((shape) => repeatedTo(shape, shapeLength)).join('');
  const inputs: readonly (readonly [string, string])[] = [
    [
      'adversarial street shapes',
      adversarialOf([
        '1 ',
        '1 a ',
        '1 N N ',
        '12 Oak Elm Pine Ash ',
        '%20',
        '+',
        '%C3',
        '1 Main St Apt 1 ',
      ]),
    ],
    [
      'adversarial encodings and prefixes',
      adversarialOf([
        '\\',
        '\\n',
        '1\\n',
        '&a',
        '&#1',
        '%u',
        '%C3',
        'HB 1 ',
        'Sr 1 ',
        'Bill 5 Main ',
      ]),
    ],
    [
      'M1-11 spelled, typeless, long-city',
      adversarialOf([
        'one ',
        'One Hundred ',
        'twenty-one Main ',
        '1 a, b, in 4620 ',
        '1 Main St, A B C D E F ',
        '1 Main St\\nA B C D E ',
      ]),
    ],
    [
      'M1-11 military near misses',
      adversarialOf(['PSC 1 ', 'Unit 1 Box 1 ', 'APO AE ', 'USS A B ']),
    ],
    // Quadratic before the M1-11 final pass: a ZIP break of two adjacent optional whitespace runs.
    ['address, then 16 Ki spaces', `1 Main St${' '.repeat(16 * KIBIBYTE)}x`],
    ['address, then 16 Ki line breaks', `1 Main St${'\n'.repeat(16 * KIBIBYTE)}x`],
  ];
  return inputs.map(([name, text]) => ({
    name: `scrub: ${name}`,
    formerTest: 'redaction.test.ts',
    formerBudgetMs: FORMER_BUDGET_MS.adversarialScan,
    inputLength: text.length,
    run: () => scrubStreetAddresses(text),
  }));
}

/** The round-2 tester's mixed log text: operational noise with an address every seventh line. */
function mixedLogText(targetLength: number): string {
  const filler =
    'Processed HB 1001 - committee referral to Ways and Means; roll call 119-2-00244 recorded ' +
    '57-41 in favor; district IN-CD-07 turnout steady; GEOID 18097 confirmed; timestamp ' +
    '2026-09-26T00:00:00Z; ingest federal:bills:119 watermark advanced. ';
  const addresses = [
    '200 W Washington St, Indianapolis, IN 46204. ',
    '715 S Calhoun St, Fort Wayne, IN 46802. ',
    '1 Monument Cir. ',
    '1234 N 600 E, Lafayette. ',
    '100 N Senate Ave, Suite 300, Indianapolis, IN 46204-2213. ',
  ] as const;
  const blocks = Array.from({ length: Math.ceil(targetLength / filler.length) }, (_, iteration) =>
    iteration % 7 === 0
      ? `${filler}${addresses[Math.floor(iteration / 7) % addresses.length]}`
      : filler,
  );
  return blocks.join('');
}

function roundTwoCases(): readonly BenchCase[] {
  const nestingRounds = 50;
  const deeplyNested = Array.from({ length: nestingRounds }).reduce<string>(
    (text) => encodeURIComponent(text),
    '200 W Washington St, Indianapolis, IN 46204',
  );
  const inputs: readonly (readonly [string, string])[] = [
    ['64 KiB of mixed text', mixedLogText(64 * KIBIBYTE)],
    ['256 KiB of mixed text', mixedLogText(QUARTER_MEBIBYTE)],
    ['64 KiB of digits', '7'.repeat(64 * KIBIBYTE)],
    ['10,000 percent signs', '%'.repeat(10_000)],
    ['50 rounds of percent-encoding', deeplyNested],
  ];
  return inputs.map(([name, text]) => ({
    name: `scrub: ${name}`,
    formerTest: 'redaction.round2.acceptance.test.ts',
    formerBudgetMs: FORMER_BUDGET_MS.roundTwoDefect,
    inputLength: text.length,
    run: () => scrubStreetAddresses(text),
  }));
}

function sameTextKeysCase(): BenchCase {
  const keyCount = 20_000;
  const record = Object.fromEntries(
    Array.from({ length: keyCount }, (_, index) => [`${index + 1} Main St`, index]),
  );
  // Lines go nowhere: the cost measured is pino's serialisation and the redaction hook.
  const logger = createLogger({ destination: { write: () => undefined } });
  return {
    name: 'log 20,000 same-text keys',
    formerTest: 'create-logger.test.ts',
    formerBudgetMs: FORMER_BUDGET_MS.sameTextKeys,
    inputLength: JSON.stringify(record).length,
    run: () => logger.info(record, 'address-keyed cache'),
  };
}

/** Milliseconds `run` takes on the wall clock, once. */
function elapsedMs(run: () => unknown): number {
  const startedAt = performance.now();
  run();
  return performance.now() - startedAt;
}

/**
 * The fastest of {@link TIMED_RUNS} wall-clock runs of a case, and the lowest of
 * {@link TIMED_RUNS} calibrated CPU ratios, each taken within one timing (work and calibration
 * measured side by side, never a fast run of one against a slow run of the other).
 */
function measure(benchCase: BenchCase): BenchRow {
  const fastestMs = Math.min(...Array.from({ length: TIMED_RUNS }, () => elapsedMs(benchCase.run)));
  const calibrationRatio = Math.min(
    ...Array.from({ length: TIMED_RUNS }, () => {
      const timing = timeAgainstLinearCalibration(benchCase.run, benchCase.inputLength);
      return timing.fastestWorkCpuMs / timing.fastestCalibrationCpuMs;
    }),
  );
  return { benchCase, fastestMs, calibrationRatio };
}

const COLUMNS = [
  { heading: 'case', width: 44, align: 'left' },
  { heading: 'input', width: 9, align: 'right' },
  { heading: 'budget ms', width: 10, align: 'right' },
  { heading: 'fastest ms', width: 11, align: 'right' },
  { heading: 'CPU × calib.', width: 13, align: 'right' },
  { heading: 'verdict', width: 8, align: 'left' },
] as const;

function formatLine(cells: readonly string[]): string {
  return `${COLUMNS.map((column, index) => {
    const cell = cells[index] ?? '';
    return column.align === 'left' ? cell.padEnd(column.width) : cell.padStart(column.width);
  }).join('  ')}\n`;
}

function formatRow(row: BenchRow): string {
  return formatLine([
    row.benchCase.name,
    `${(row.benchCase.inputLength / KIBIBYTE).toFixed(1)} K`,
    row.benchCase.formerBudgetMs.toString(),
    row.fastestMs.toFixed(2),
    row.calibrationRatio.toFixed(1),
    row.fastestMs < row.benchCase.formerBudgetMs ? 'within' : 'OVER',
  ]);
}

function main(): void {
  const cases: readonly BenchCase[] = [
    ...normalisationCases(),
    ...scrubCases(),
    ...adversarialCases(),
    ...roundTwoCases(),
    sameTextKeysCase(),
  ];
  process.stdout.write(
    `Log redaction cost: fastest of ${TIMED_RUNS} wall-clock runs against the former absolute budgets.\n` +
      `The tests allow CPU time up to ${CALIBRATED_TIME_FACTOR} × calib. (a linear pattern pass over ` +
      `the same length).\n\n`,
  );
  process.stdout.write(formatLine(COLUMNS.map((column) => column.heading)));
  process.stdout.write(formatLine(COLUMNS.map((column) => '-'.repeat(column.width))));
  for (const benchCase of cases) {
    process.stdout.write(formatRow(measure(benchCase)));
  }
}

main();
