/**
 * The vote page's recorded fixtures (M2-08 §8.3): file name → the stored natural key it was recorded
 * from. Shared by the recorder (scripts/record-vote-fixtures.ts) and the loader (vote-fixtures.ts).
 */
import type { VoteSourceKey } from '../server/read-models/route-keys.js';

/** The only database vote fixtures may come from. */
export const VOTE_FIXTURE_DATABASE_NAME = 'justus';

export const VOTE_FIXTURES = {
  /** Bill vote, Failed, majority 1/2, 9 rows, motion kind null. */
  'us-house-119-2-100': { source: 'congress_gov', sourceId: '119-2-100' },
  /** House amendment with the bare number 235 and 2 documents. */
  'us-house-119-2-243': { source: 'congress_gov', sourceId: '119-2-243' },
  /** Speaker election: `other` options, all counts 0, passed null, no document. */
  'us-house-119-1-2': { source: 'congress_gov', sourceId: '119-1-2' },
  /** Bill (H.Con.Res. 89) rejected, 2 rows, no District column. */
  'us-senate-119-2-00244': { source: 'senate_gov', sourceId: '119-2-00244' },
  /** Senate amendment to S. 4668. */
  'us-senate-119-2-00242': { source: 'senate_gov', sourceId: '119-2-00242' },
  /** One nomination. */
  'us-senate-119-2-00241': { source: 'senate_gov', sourceId: '119-2-00241' },
  /** En bloc: 107 documents, the heaviest document list. */
  'us-senate-119-1-00546': { source: 'senate_gov', sourceId: '119-1-00546' },
  /** One nomination whose title gave a 375-character meta description (M2-29). */
  'us-senate-119-1-00531': { source: 'senate_gov', sourceId: '119-1-00531' },
  /** A bill vote whose question and result together pass the description limit (M2-29 review). */
  'us-senate-119-1-00557': { source: 'senate_gov', sourceId: '119-1-00557' },
  /** Vice President tie-break. */
  'us-senate-119-2-00009': { source: 'senate_gov', sourceId: '119-2-00009' },
  /** 100 rows with excused, did not vote and no (the heaviest table). */
  'in-2026-house-403': { source: 'openstates', sourceId: 'in:2026:house:rc:403' },
  /** Indiana Senate vote with Andy Zay (no seat at the vote's date). */
  'in-2026-senate-12': { source: 'openstates', sourceId: 'in:2026:senate:rc:12' },
  /** Question without the bill identifier ("Committee Report - Wesco"). */
  'in-2026-house-8': { source: 'openstates', sourceId: 'in:2026:house:rc:8' },
  /** An apostrophe in the question ("O'Brien"): the title is measured as escaped HTML. */
  'in-2026-house-134': { source: 'openstates', sourceId: 'in:2026:house:rc:134' },
} as const satisfies Readonly<Record<string, VoteSourceKey>>;

export type VoteFixtureName = keyof typeof VOTE_FIXTURES;
