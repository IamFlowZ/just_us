/**
 * The figures the marketing kit quotes (docs/marketing/figures.json, M2-28): their schema and how
 * each one reads in prose. Templates name a figure by its path, so no count or date is typed twice.
 */
import { formatSchemaIssues, summarizeSchemaIssues } from '@just-us/shared';
import { z } from 'zod';
import { formatCalendarDate } from '../../src/server/calendar-dates.js';
import { MarketingKitInvalidError } from '../../src/server/errors.js';

/** Where the counts were read. Only a production reading can be published. */
export const READING_ENVIRONMENTS = ['laptop-copy', 'staging', 'production'] as const;
export type ReadingEnvironment = (typeof READING_ENVIRONMENTS)[number];

const count = z.number().int().nonnegative();

export const marketingFiguresSchema = z
  .strictObject({
    reading: z.strictObject({
      takenOn: z.iso.date(),
      environment: z.enum(READING_ENVIRONMENTS),
      /** Whether that site offered the digest sign-up that day: DIGEST_SIGNUP_OPEN in its host.env. */
      digestSignupOpen: z.boolean(),
    }),
    seats: z.strictObject({ generalAssembly: count, congress: count }),
    counts: z.strictObject({
      bills: count,
      federalBills: count,
      indianaBills: count,
      federalBillsWithSummary: count,
      indianaBillsWithSummary: count,
      rollCallVotes: count,
    }),
    dates: z.strictObject({
      launchMonth: z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/),
      sessionYear: z.string().regex(/^\d{4}$/),
      sessionDeadline: z.iso.date(),
      federalVotesFrom: z.iso.date(),
      indianaVotesFrom: z.iso.date(),
    }),
  })
  .refine(({ counts }) => counts.federalBills + counts.indianaBills === counts.bills, {
    path: ['counts', 'bills'],
    message: 'must equal federalBills + indianaBills',
  })
  .refine(({ counts }) => counts.federalBillsWithSummary <= counts.federalBills, {
    path: ['counts', 'federalBillsWithSummary'],
    message: 'must not exceed federalBills',
  })
  .refine(({ counts }) => counts.indianaBillsWithSummary <= counts.indianaBills, {
    path: ['counts', 'indianaBillsWithSummary'],
    message: 'must not exceed indianaBills',
  });
export type MarketingFigures = Readonly<z.infer<typeof marketingFiguresSchema>>;

/** Every token path a template may use, written `{{figures.<path>}}`. */
export const FIGURE_PATHS = [
  'reading.takenOn',
  'seats.generalAssembly',
  'seats.congress',
  'counts.bills',
  'counts.federalBills',
  'counts.indianaBills',
  'counts.federalBillsWithSummary',
  'counts.indianaBillsWithSummary',
  'counts.rollCallVotes',
  'dates.launchMonth',
  'dates.sessionYear',
  'dates.sessionDeadline',
  'dates.federalVotesFrom',
  'dates.indianaVotesFrom',
] as const;
export type FigurePath = (typeof FIGURE_PATHS)[number];

/** Parses the text of figures.json. Throws MarketingKitInvalidError naming `path` and each bad field. */
export function parseMarketingFigures(json: string, path: string): MarketingFigures {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    throw new MarketingKitInvalidError([`${path} is not valid JSON`], error);
  }
  const parsed = marketingFiguresSchema.safeParse(value);
  if (!parsed.success) {
    throw new MarketingKitInvalidError([
      `${path}: ${formatSchemaIssues(summarizeSchemaIssues(parsed.error))}`,
    ]);
  }
  return parsed.data;
}

const COUNT_FORMAT = new Intl.NumberFormat('en-US');
const MONTH_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

/** Counts as '3,928'; dates as 'April 29, 2027'; months as 'January 2027'. Pure. */
export function displayFigures(figures: MarketingFigures): Readonly<Record<FigurePath, string>> {
  const { reading, seats, counts, dates } = figures;
  return {
    'reading.takenOn': formatCalendarDate(reading.takenOn),
    'seats.generalAssembly': COUNT_FORMAT.format(seats.generalAssembly),
    'seats.congress': COUNT_FORMAT.format(seats.congress),
    'counts.bills': COUNT_FORMAT.format(counts.bills),
    'counts.federalBills': COUNT_FORMAT.format(counts.federalBills),
    'counts.indianaBills': COUNT_FORMAT.format(counts.indianaBills),
    'counts.federalBillsWithSummary': COUNT_FORMAT.format(counts.federalBillsWithSummary),
    'counts.indianaBillsWithSummary': COUNT_FORMAT.format(counts.indianaBillsWithSummary),
    'counts.rollCallVotes': COUNT_FORMAT.format(counts.rollCallVotes),
    'dates.launchMonth': MONTH_FORMAT.format(new Date(`${dates.launchMonth}-01T00:00:00.000Z`)),
    'dates.sessionYear': dates.sessionYear,
    'dates.sessionDeadline': formatCalendarDate(dates.sessionDeadline),
    'dates.federalVotesFrom': formatCalendarDate(dates.federalVotesFrom),
    'dates.indianaVotesFrom': formatCalendarDate(dates.indianaVotesFrom),
  };
}
