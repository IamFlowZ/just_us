import { describe, expect, it } from 'vitest';
import { MarketingKitInvalidError } from '../../src/server/errors.js';
import {
  displayFigures,
  FIGURE_PATHS,
  type MarketingFigures,
  marketingFiguresSchema,
  parseMarketingFigures,
} from './marketing-figures.js';

const FIGURES: MarketingFigures = {
  reading: { takenOn: '2027-01-05', environment: 'production' },
  seats: { generalAssembly: 150, congress: 11 },
  counts: {
    bills: 3928,
    federalBills: 2993,
    indianaBills: 935,
    federalBillsWithSummary: 1304,
    indianaBillsWithSummary: 871,
    rollCallVotes: 2280,
  },
  dates: {
    launchMonth: '2027-01',
    sessionYear: '2027',
    sessionDeadline: '2027-04-29',
    digestPlannedFor: 'later in 2027',
    federalVotesFrom: '2025-01-03',
    indianaVotesFrom: '2025-11-18',
  },
};
const parse = (value: unknown): MarketingFigures =>
  parseMarketingFigures(JSON.stringify(value), 'figures.json');

/** 'reading.takenOn' and so on for every leaf of the figures. */
const leafPaths = (figures: MarketingFigures): readonly string[] =>
  Object.entries(figures).flatMap(([group, values]) =>
    Object.keys(values).map((key) => `${group}.${key}`),
  );

describe('displayFigures', () => {
  it('formats counts, dates, months and text for prose', () => {
    expect(displayFigures(FIGURES)).toMatchObject({
      'reading.takenOn': 'January 5, 2027',
      'counts.bills': '3,928',
      'seats.congress': '11',
      'dates.launchMonth': 'January 2027',
      'dates.sessionYear': '2027',
      'dates.sessionDeadline': 'April 29, 2027',
      'dates.digestPlannedFor': 'later in 2027',
    });
  });

  it('has a display value for exactly FIGURE_PATHS', () => {
    expect(Object.keys(displayFigures(FIGURES)).sort()).toEqual([...FIGURE_PATHS].sort());
  });
});

describe('FIGURE_PATHS', () => {
  it('is every leaf of the schema except the reading environment, which is not prose', () => {
    expect([...FIGURE_PATHS, 'reading.environment'].sort()).toEqual([...leafPaths(FIGURES)].sort());
  });
});

describe('parseMarketingFigures', () => {
  it('accepts valid figures', () => {
    expect(parse(FIGURES)).toEqual(FIGURES);
  });

  it('names the file when it is not JSON', () => {
    expect(() => parseMarketingFigures('{', 'docs/figures.json')).toThrow(
      /docs\/figures\.json is not valid JSON/,
    );
  });

  it.each([
    ['an unknown key', { ...FIGURES, extra: 1 }, /extra/],
    ['a fraction', { ...FIGURES, seats: { ...FIGURES.seats, congress: 1.5 } }, /seats\.congress/],
    [
      'an unknown environment',
      { ...FIGURES, reading: { ...FIGURES.reading, environment: 'local' } },
      /reading\.environment/,
    ],
    [
      'a month that does not exist',
      { ...FIGURES, dates: { ...FIGURES.dates, launchMonth: '2027-13' } },
      /dates\.launchMonth/,
    ],
    [
      'a day that does not exist',
      { ...FIGURES, dates: { ...FIGURES.dates, sessionDeadline: '2027-02-30' } },
      /dates\.sessionDeadline/,
    ],
    [
      'bills that do not add up',
      { ...FIGURES, counts: { ...FIGURES.counts, bills: 1 } },
      /counts\.bills: must equal/,
    ],
    [
      'more federal summaries than bills',
      { ...FIGURES, counts: { ...FIGURES.counts, federalBillsWithSummary: 2994 } },
      /counts\.federalBillsWithSummary/,
    ],
    [
      'more Indiana summaries than bills',
      { ...FIGURES, counts: { ...FIGURES.counts, indianaBillsWithSummary: 936 } },
      /counts\.indianaBillsWithSummary/,
    ],
  ])('rejects %s, naming the field', (_name, value, message) => {
    expect(marketingFiguresSchema.safeParse(value).success).toBe(false);
    expect(() => parse(value)).toThrow(MarketingKitInvalidError);
    expect(() => parse(value)).toThrow(message);
  });
});
