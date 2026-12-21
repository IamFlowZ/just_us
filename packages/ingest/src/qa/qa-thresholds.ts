/**
 * The QA thresholds (M1-08 §1.6). They are acceptance criteria, reviewed like code, so they live
 * here rather than in configuration.
 */
export const QA_THRESHOLDS = {
  /** Unresolved live Indiana positions (under live votes) / all of them. */
  indianaUnresolvedPositionRateMax: 0.005,
  /** No unresolved (session, chamber, printed name) on more live votes than this. */
  indianaUnresolvedNameVotesMax: 10,
  /** Unresolved live Indiana sponsorships / all of them. */
  indianaUnresolvedSponsorshipRateMax: 0.005,
  /**
   * Indiana bills and joint resolutions (hb, sb, hjr, sjr) with a current LSA digest / all of them,
   * per session (M2-11 Q3). Below it the coverage check warns.
   */
  indianaDigestCoverageMin: 0.85,
  /** Seats per Indiana chamber. */
  indianaSeats: { house: 100, senate: 50 },
  /** Indiana's federal delegation. */
  federalSeats: { house: 9, senate: 2 },
  /** Legislators credited as the presiding officer per session and chamber. */
  presidingOfficerLegislatorsMax: 1,
  /** Clerk-sourced live House votes per session before P4's backoff is warranted. */
  clerkSourcedVotesPerSessionMax: 25,
  /** yes + no + present + not voting of a House vote (435 seats minus vacancies). */
  houseVoteTallyMin: 400,
  /**
   * M2-18 U3. Warn at this many completed successful bills runs since a federal bill was created
   * without its detail; fail at twice it. 12 = ⌈2,993 / 250⌉: one whole-Congress backfill at the bare
   * `--hydrate` budget.
   */
  federalDetailPendingRunsWarn: 12,
  /** A `running` row older than this is stale (the longest run takes about 2.5 h). */
  staleRunningRunAgeMs: 6 * 3_600_000,
} as const;

/** The thresholds' shape; tests pass variations. */
export type QaThresholds = {
  readonly [Key in keyof typeof QA_THRESHOLDS]: (typeof QA_THRESHOLDS)[Key] extends object
    ? { readonly [Inner in keyof (typeof QA_THRESHOLDS)[Key]]: number }
    : number;
};
