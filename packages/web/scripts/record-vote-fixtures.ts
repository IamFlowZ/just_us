/**
 * `just web-record-vote-fixtures`: records the vote page's fixtures (M2-08 §8.3) from the DEV
 * database as the read-only web role. Each file is one `VotePageView` exactly as
 * `readVotePages(db, { kind: 'keys', keys })` returns it, under a header naming where it came from.
 * Refuses any database not named `justus`; a key that matches no live vote stops the recorder.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDatabaseConnectionString } from '@just-us/db';
import { createBuildDatabase } from '../src/server/build-database.js';
import { readVotePages } from '../src/server/read-models/read-vote-pages.js';
import type { VoteSourceKey } from '../src/server/read-models/route-keys.js';
import { loadWebEnvironment } from '../src/server/web-environment.js';
import { VOTE_FIXTURE_DATABASE_NAME, VOTE_FIXTURES } from '../src/testing/vote-fixture-names.js';
import { runWebScript } from './run-web-script.js';

const FIXTURES_DIRECTORY = fileURLToPath(
  new URL('../src/components/vote/fixtures/', import.meta.url),
);

function describeKey(key: VoteSourceKey): string {
  return `${key.source} ${key.sourceId}`;
}

runWebScript(async () => {
  const environment = loadWebEnvironment();
  const { databaseName } = parseDatabaseConnectionString(environment.WEB_DATABASE_URL.reveal());
  if (databaseName !== VOTE_FIXTURE_DATABASE_NAME) {
    throw new Error(
      `Vote fixtures are recorded from the dev database "${VOTE_FIXTURE_DATABASE_NAME}" only; WEB_DATABASE_URL names "${databaseName}".`,
    );
  }
  const database = await createBuildDatabase(environment);
  const fixtures = Object.entries(VOTE_FIXTURES);
  const views = await readVotePages(database, {
    kind: 'keys',
    keys: fixtures.map(([, key]) => key),
  });
  const recordedAt = new Date().toISOString();
  await mkdir(FIXTURES_DIRECTORY, { recursive: true });
  for (const [name, key] of fixtures) {
    const view = views.find(
      (candidate) =>
        candidate.routeKey.sourceId === key.sourceId && candidate.source === key.source,
    );
    if (view === undefined) {
      throw new Error(
        `vote ${describeKey(key)} not found in ${VOTE_FIXTURE_DATABASE_NAME}. Pick a replacement with the same case and record it on the card.`,
      );
    }
    const file = {
      header: {
        recordedAt,
        database: VOTE_FIXTURE_DATABASE_NAME,
        source: key.source,
        sourceId: key.sourceId,
      },
      view,
    };
    await writeFile(
      join(FIXTURES_DIRECTORY, `${name}.json`),
      `${JSON.stringify(file, null, 2)}\n`,
      'utf8',
    );
    console.error(`wrote ${name}.json (${view.positions.length} positions)`);
  }
});
