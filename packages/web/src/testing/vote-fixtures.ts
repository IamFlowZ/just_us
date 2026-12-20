/**
 * Loads the vote page's recorded fixtures (src/components/vote/fixtures/, written by
 * `just web-record-vote-fixtures` from the dev database). Views are plain JSON, so nothing is
 * revived; every file is parsed with zod into a VotePageView, and must be the vote its name says.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CHAMBERS, GOVERNMENT_LEVELS, SOURCE_SYSTEMS, VOTE_OPTIONS } from '@just-us/db';
import { z } from 'zod';
import type { VotePageView } from '../server/read-models/vote-page-view.js';
import {
  VOTE_FIXTURE_DATABASE_NAME,
  VOTE_FIXTURES,
  type VoteFixtureName,
} from './vote-fixture-names.js';

const FIXTURES_DIRECTORY = new URL('../components/vote/fixtures/', import.meta.url);

const nullableString = z.string().nullable();

const votePositionViewSchema = z.strictObject({
  voterKey: z.string(),
  voterName: z.string(),
  option: z.enum(VOTE_OPTIONS),
  rawOption: z.string(),
  positionParty: nullableString,
  legislator: z
    .strictObject({
      slug: z.string(),
      displayName: z.string(),
      givenName: nullableString,
      familyName: nullableString,
      party: nullableString,
    })
    .nullable(),
  seatAtVote: z
    .strictObject({ districtNumber: z.number().int().nullable(), termParty: nullableString })
    .nullable(),
  seatedInOtherChamberAtVote: z.boolean(),
});

/** VotePageView (read-models/vote-page-view.ts), field for field. */
export const votePageViewSchema: z.ZodType<VotePageView> = z.strictObject({
  routeKey: z.strictObject({
    level: z.enum(GOVERNMENT_LEVELS),
    chamber: z.enum(CHAMBERS),
    sessionIdentifier: z.string(),
    congressSession: z.number().int().nullable(),
    rollCallNumber: z.number().int().nullable(),
    sourceId: z.string(),
  }),
  source: z.enum(SOURCE_SYSTEMS),
  sessionName: z.string(),
  votedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  votedAt: z.string().nullable(),
  question: z.string(),
  motionKind: nullableString,
  description: nullableString,
  result: z.string(),
  passed: z.boolean().nullable(),
  majorityRequirement: nullableString,
  counts: z.strictObject({
    yes: z.number().int(),
    no: z.number().int(),
    present: z.number().int(),
    notVoting: z.number().int(),
  }),
  tieBreaker: z.strictObject({ byWhom: z.string(), option: z.enum(['yes', 'no']) }).nullable(),
  bill: z
    .strictObject({
      routeKey: z.strictObject({
        level: z.enum(GOVERNMENT_LEVELS),
        sessionIdentifier: z.string(),
        billType: z.string(),
        number: z.number().int(),
      }),
      slug: z.string(),
      identifier: z.string(),
      title: z.string(),
    })
    .nullable(),
  amendmentNumber: nullableString,
  documents: z.array(
    z.strictObject({ type: z.string(), number: nullableString, title: nullableString }),
  ),
  sourceUrl: nullableString,
  positions: z.array(votePositionViewSchema),
});

const voteFixtureFileSchema = z.strictObject({
  header: z.strictObject({
    recordedAt: z.string(),
    database: z.literal(VOTE_FIXTURE_DATABASE_NAME),
    source: z.enum(SOURCE_SYSTEMS),
    sourceId: z.string(),
  }),
  view: votePageViewSchema,
});

/** Reads one recorded VotePageView and checks it is the vote its name says. */
export function loadVoteFixture(name: VoteFixtureName): VotePageView {
  const text = readFileSync(fileURLToPath(new URL(`${name}.json`, FIXTURES_DIRECTORY)), 'utf8');
  const file = voteFixtureFileSchema.parse(JSON.parse(text));
  const expected = VOTE_FIXTURES[name];
  if (file.header.source !== expected.source || file.view.routeKey.sourceId !== expected.sourceId) {
    throw new Error(`Fixture ${name}.json does not hold ${expected.source} ${expected.sourceId}`);
  }
  return file.view;
}

/** Every fixture name, in VOTE_FIXTURES order. */
export const VOTE_FIXTURE_NAMES = Object.keys(VOTE_FIXTURES) as readonly VoteFixtureName[];
