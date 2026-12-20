/** The bill page's recorded fixtures (M2-07 §8.3): which bills, and the header each file carries. */

/** Every case of the design's fixture table, by bills.slug (the fixture file name). */
export const BILL_PAGE_FIXTURE_SLUGS = [
  /** Worst case: 4 current CRS rows (the 168,310-character Public Law summary), 114 actions with duplicates, 47 roll calls, PLAW version. */
  'hr-1-119',
  /** LSA digest, 6 versions without dates, 3 roll calls, all four Indiana roles. */
  'hb-1001-2026',
  /** Indiana vehicle bill: no digest. */
  'sb-40-2026',
  /** Federal, no CRS summary, no roll calls, a non-Indiana senator as sponsor. */
  's-68-119',
  /** CRS body with a bold title line and a 13-item list. */
  'hr-7567-119',
  /** CRS `\[ *sic* \]` inside `**…**`. */
  'hr-275-119',
  /** Withdrawn Indiana cosponsor. */
  'hr-9535-119',
  /** No versions yet. */
  'hr-10401-119',
  /** A version with no public link. */
  's-2398-119',
  /** Indiana actions out of date order. */
  'sb-179-2026',
  /** Indiana House resolution: `hr` at the state level, no digest. */
  'hr-15-2026',
] as const;

export type BillPageFixtureSlug = (typeof BILL_PAGE_FIXTURE_SLUGS)[number];

export interface BillPageFixtureHeader {
  readonly recordedAt: string;
  readonly database: 'justus';
  /** `{ actions: [recorded count, kept count] }` when whole action elements were dropped. */
  readonly trimmed: { readonly actions: readonly [number, number] } | null;
}
