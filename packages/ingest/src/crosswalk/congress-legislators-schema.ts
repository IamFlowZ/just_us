import { z } from 'zod';
import { LIS_MEMBER_ID_PATTERN } from '../federal/senate/roll-call-vote-schema.js';
import { BIOGUIDE_ID_PATTERN } from '../federal/senate/support/identifier-patterns.js';

/** @unitedstates congress-legislators, current members (CC0; ~1.4 MB). */
export const CONGRESS_LEGISLATORS_CURRENT_URL =
  'https://unitedstates.github.io/congress-legislators/legislators-current.json' as const;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Term types in the file: senators and representatives (delegates are 'rep'). */
export const CONGRESS_LEGISLATOR_TERM_TYPES = ['sen', 'rep'] as const;
/** One of {@link CONGRESS_LEGISLATOR_TERM_TYPES}. */
export type CongressLegislatorTermType = (typeof CONGRESS_LEGISLATOR_TERM_TYPES)[number];

/** `legislators-current.json`, validated over all ~539 records at recording time. */
export const currentLegislatorsSchema = z.array(
  z.looseObject({
    id: z.looseObject({
      bioguide: z.string().regex(BIOGUIDE_ID_PATTERN),
      /** Exactly the 100 senators. */
      lis: z.string().regex(LIS_MEMBER_ID_PATTERN).optional(),
      /** A JSON number: 412428. */
      govtrack: z.number().int().positive().optional(),
      opensecrets: z.string().min(1).optional(),
      /** A list: ['H0IN09070', 'S6IN00191']. */
      fec: z.array(z.string().min(1)).optional(),
      wikidata: z
        .string()
        .regex(/^Q\d+$/)
        .optional(),
      wikipedia: z.string().min(1).optional(),
    }),
    terms: z
      .array(
        z.looseObject({
          type: z.enum(CONGRESS_LEGISLATOR_TERM_TYPES),
          start: isoDate,
          end: isoDate,
        }),
      )
      .min(1),
  }),
);
/** The validated file. */
export type CurrentLegislators = z.output<typeof currentLegislatorsSchema>;
