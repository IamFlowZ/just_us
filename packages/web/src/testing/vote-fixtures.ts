/**
 * Loads the vote page's recorded fixtures (src/components/vote/fixtures/, written by
 * `just web-record-vote-fixtures` from the dev database). Views are plain JSON, so nothing is
 * revived; the header is the boundary check.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { VotePageView } from '../server/read-models/vote-page-view.js';
import {
  VOTE_FIXTURE_DATABASE_NAME,
  VOTE_FIXTURES,
  type VoteFixtureName,
} from './vote-fixture-names.js';

const FIXTURES_DIRECTORY = new URL('../components/vote/fixtures/', import.meta.url);

const voteFixtureFileSchema = z.object({
  header: z.object({
    recordedAt: z.string(),
    database: z.literal(VOTE_FIXTURE_DATABASE_NAME),
    source: z.string(),
    sourceId: z.string(),
  }),
  view: z
    .object({
      routeKey: z.object({ sourceId: z.string() }).loose(),
      positions: z.array(z.unknown()),
    })
    .loose(),
});

/** Reads one recorded VotePageView and checks it is the vote its name says. */
export function loadVoteFixture(name: VoteFixtureName): VotePageView {
  const text = readFileSync(fileURLToPath(new URL(`${name}.json`, FIXTURES_DIRECTORY)), 'utf8');
  const file = voteFixtureFileSchema.parse(JSON.parse(text));
  const expected = VOTE_FIXTURES[name];
  if (file.header.source !== expected.source || file.view.routeKey.sourceId !== expected.sourceId) {
    throw new Error(`Fixture ${name}.json does not hold ${expected.source} ${expected.sourceId}`);
  }
  // Written from this exact type by the recorder (readVotePages); the header check is the boundary.
  return file.view as unknown as VotePageView;
}

/** Every fixture name, in VOTE_FIXTURES order. */
export const VOTE_FIXTURE_NAMES = Object.keys(VOTE_FIXTURES) as readonly VoteFixtureName[];
