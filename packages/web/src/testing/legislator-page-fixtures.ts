/**
 * The legislator page's recorded fixtures (src/components/legislator/fixtures/, written by
 * `just web-record-legislator-fixtures` from the dev database): LegislatorPageView documents,
 * parsed at the boundary with a schema typed against the view, so a drifted file fails loudly.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CHAMBERS, GOVERNMENT_LEVELS, VOTE_OPTIONS } from '@just-us/db';
import { z } from 'zod';
import {
  ACTIVITY_BASES,
  type LegislatorPageView,
} from '../server/read-models/legislator-page-view.js';
import { SPONSORSHIP_ROLES } from '../server/read-models/sponsorship-roles.js';

/** The only database fixtures may come from. */
export const LEGISLATOR_FIXTURE_DATABASE = 'justus';

/**
 * M2-06 §8.3's cases, after the drift rule (recorded on the card):
 * - andre-carson: federal House, most sponsorships (over-limit count sentence), longest title;
 * - todd-young: federal Senate, statewide district (number null), Senate votes without bills;
 * - mark-genda: Indiana House, all four roles, undated sponsorships ('introduced' basis);
 * - allissa-impink: Indiana Senate, serving, no votes and no bills (replaces tyler-johnson, whose
 *   Senate votes M2-14 restored);
 * - andy-zay: inactive, no terms, no sponsorships, 6 votes (no-seat-on-record);
 * - greg-walker: inactive, a term that ended 2026-11-03 (former);
 * - michelle-davis: moved chambers, Senate District 41 since 2026-11-04 with only Indiana House
 *   votes recorded (the chamber-mover case, M2-06 review).
 */
export const LEGISLATOR_FIXTURE_SLUGS = [
  'allissa-impink',
  'andre-carson',
  'andy-zay',
  'greg-walker',
  'mark-genda',
  'michelle-davis',
  'todd-young',
] as const;
export type LegislatorFixtureSlug = (typeof LEGISLATOR_FIXTURE_SLUGS)[number];

const FIXTURES_DIRECTORY = new URL('../components/legislator/fixtures/', import.meta.url);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const governmentLevel = z.enum(GOVERNMENT_LEVELS);
const chamber = z.enum(CHAMBERS);

const billRouteKey = z.strictObject({
  level: governmentLevel,
  sessionIdentifier: z.string(),
  billType: z.string(),
  number: z.number().int(),
});

const voteRouteKey = z.strictObject({
  level: governmentLevel,
  chamber,
  sessionIdentifier: z.string(),
  congressSession: z.number().int().nullable(),
  rollCallNumber: z.number().int().nullable(),
  sourceId: z.string(),
});

export const legislatorPageViewSchema: z.ZodType<LegislatorPageView> = z.strictObject({
  slug: z.string(),
  displayName: z.string(),
  familyName: z.string().nullable(),
  level: governmentLevel,
  party: z.string().nullable(),
  websiteUrl: z.string().nullable(),
  terms: z.array(
    z.strictObject({
      chamber,
      party: z.string().nullable(),
      startOn: isoDate,
      endOn: isoDate.nullable(),
      district: z.strictObject({
        code: z.string(),
        name: z.string(),
        number: z.number().int().nullable(),
      }),
    }),
  ),
  sponsorships: z.array(
    z.strictObject({
      role: z.enum(SPONSORSHIP_ROLES),
      total: z.number().int().nonnegative(),
      recent: z.array(
        z.strictObject({
          billRouteKey,
          billSlug: z.string(),
          billIdentifier: z.string(),
          billTitle: z.string(),
          sessionName: z.string(),
          activityOn: isoDate.nullable(),
          activityBasis: z.enum(ACTIVITY_BASES).nullable(),
        }),
      ),
    }),
  ),
  voteTotal: z.number().int().nonnegative(),
  recentVotes: z.array(
    z.strictObject({
      voteRouteKey,
      votedOn: isoDate,
      chamber,
      question: z.string(),
      description: z.string().nullable(),
      result: z.string(),
      passed: z.boolean().nullable(),
      option: z.enum(VOTE_OPTIONS),
      rawOption: z.string(),
      bill: z
        .strictObject({
          routeKey: billRouteKey,
          slug: z.string(),
          identifier: z.string(),
          title: z.string(),
        })
        .nullable(),
    }),
  ),
});

const fixtureFileSchema = z.strictObject({
  header: z.strictObject({
    recordedAt: z.string(),
    database: z.literal(LEGISLATOR_FIXTURE_DATABASE),
  }),
  view: legislatorPageViewSchema,
});

/** Reads and parses one recorded view. */
export function loadLegislatorFixture(slug: LegislatorFixtureSlug): LegislatorPageView {
  const text = readFileSync(fileURLToPath(new URL(`${slug}.json`, FIXTURES_DIRECTORY)), 'utf8');
  return fixtureFileSchema.parse(JSON.parse(text)).view;
}

/** Every recorded view, in LEGISLATOR_FIXTURE_SLUGS order. */
export function loadAllLegislatorFixtures(): readonly LegislatorPageView[] {
  return LEGISLATOR_FIXTURE_SLUGS.map(loadLegislatorFixture);
}
