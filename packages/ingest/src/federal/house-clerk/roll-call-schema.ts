/**
 * House Clerk roll-call XML (`https://clerk.house.gov/evs/{year}/roll{NNN}.xml`) as fast-xml-parser
 * emits it through `getXml`: every value a string, attributes under '@_', text under '#text'.
 * Derived from the recorded fixtures (2026 rolls 1, 100, 123, 300, 306, 313, 314).
 */
import { z } from 'zod';

/** Dotted paths that must always parse as arrays, even with one child. */
export const HOUSE_CLERK_ROLL_CALL_ARRAY_PATHS = [
  'rollcall-vote.vote-data.recorded-vote',
  'rollcall-vote.vote-metadata.vote-totals.totals-by-party',
] as const;

const digits = z
  .string()
  .regex(/^\d+$/)
  .transform((value) => Number(value));

/** `<vote-totals><totals-by-vote>`: the chamber totals. */
const totalsByVoteSchema = z
  .object({
    'yea-total': digits,
    'nay-total': digits,
    'present-total': digits,
    'not-voting-total': digits,
  })
  .loose();

/** One `<recorded-vote>`: `name-id` is the bioguide id. */
const recordedVoteSchema = z
  .object({
    legislator: z
      .object({
        '#text': z.string().optional(),
        '@_name-id': z.string().min(1),
        '@_state': z.string().length(2),
        '@_party': z.string().optional(),
        '@_unaccented-name': z.string().optional(),
      })
      .loose(),
    /** Yea | Aye | Nay | No | Present | Not Voting | a candidate's name */
    vote: z.string().min(1),
  })
  .loose();

/** `<rollcall-vote>`. */
export const clerkRollCallSchema = z
  .object({
    'rollcall-vote': z
      .object({
        'vote-metadata': z
          .object({
            congress: digits,
            /** '1st' | '2nd' */
            session: z.string(),
            'rollcall-num': digits,
            /** 'H R 5103' | 'H RES 1530' | 'QUORUM' */
            'legis-num': z.string().optional(),
            /** Mixed content is possible; flattened with xmlTextContent. */
            'vote-question': z.unknown(),
            'vote-type': z.string(),
            'vote-result': z.string().optional(),
            /** '25-Mar-2026' */
            'action-date': z.string(),
            'action-time': z
              .object({ '#text': z.string().optional(), '@_time-etz': z.string() })
              .loose()
              .optional(),
            'vote-desc': z.unknown().optional(),
            'amendment-num': z.string().optional(),
            'vote-totals': z
              .object({ 'totals-by-vote': totalsByVoteSchema.optional() })
              .loose()
              .optional(),
          })
          .loose(),
        'vote-data': z.object({ 'recorded-vote': z.array(recordedVoteSchema) }).loose(),
      })
      .loose(),
  })
  .loose();

/** The parsed document root. */
export type ClerkRollCallDocument = z.output<typeof clerkRollCallSchema>;
/** `<rollcall-vote>`. */
export type ClerkRollCall = ClerkRollCallDocument['rollcall-vote'];
/** One recorded vote. */
export type ClerkRecordedVote = ClerkRollCall['vote-data']['recorded-vote'][number];
