/**
 * `just web-record-legislator-fixtures`: records the legislator page's LegislatorPageView fixtures
 * (M2-06 §8.3) from the DEV database as the read-only web role, through M2-05's
 * readLegislatorPages with selection keys. Refuses any database not named `justus`. Writes pretty
 * JSON with sorted keys to src/components/legislator/fixtures/<slug>.json. Every named slug must
 * exist; a missing one stops the recorder, and its replacement (one with the same case, picked with
 * one SQL query) is recorded on the card.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDatabaseConnectionString } from '@just-us/db';
import { createBuildDatabase } from '../src/server/build-database.js';
import { LEGISLATOR_PAGE_LIMITS } from '../src/server/read-models/legislator-page-limits.js';
import { readLegislatorPages } from '../src/server/read-models/read-legislator-pages.js';
import { loadWebEnvironment } from '../src/server/web-environment.js';
import {
  LEGISLATOR_FIXTURE_DATABASE,
  LEGISLATOR_FIXTURE_SLUGS,
} from '../src/testing/legislator-page-fixtures.js';
import { runWebScript } from './run-web-script.js';

const FIXTURES_DIRECTORY = fileURLToPath(
  new URL('../src/components/legislator/fixtures/', import.meta.url),
);

/** Sorts object keys recursively so re-recording unchanged data gives an identical file. */
function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, child]) => [key, sortKeysDeep(child)]),
    );
  }
  return value;
}

runWebScript(async () => {
  const environment = loadWebEnvironment();
  const { databaseName } = parseDatabaseConnectionString(environment.WEB_DATABASE_URL.reveal());
  if (databaseName !== LEGISLATOR_FIXTURE_DATABASE) {
    throw new Error(
      `Fixtures are recorded from the dev database "${LEGISLATOR_FIXTURE_DATABASE}" only; WEB_DATABASE_URL names "${databaseName}".`,
    );
  }
  const database = await createBuildDatabase(environment);
  const views = await readLegislatorPages(database, LEGISLATOR_PAGE_LIMITS, {
    kind: 'keys',
    keys: LEGISLATOR_FIXTURE_SLUGS,
  });
  const missing = LEGISLATOR_FIXTURE_SLUGS.filter(
    (slug) => !views.some((view) => view.slug === slug),
  );
  if (missing.length > 0) {
    throw new Error(
      `legislators not found in ${LEGISLATOR_FIXTURE_DATABASE}: ${missing.join(', ')}. Pick a replacement with the same case and record it on the card.`,
    );
  }
  const header = { recordedAt: new Date().toISOString(), database: LEGISLATOR_FIXTURE_DATABASE };
  await mkdir(FIXTURES_DIRECTORY, { recursive: true });
  for (const view of views) {
    const fileName = `${view.slug}.json`;
    await writeFile(
      join(FIXTURES_DIRECTORY, fileName),
      `${JSON.stringify(sortKeysDeep({ header, view }), null, 2)}\n`,
      'utf8',
    );
    console.error(`wrote ${fileName}`);
  }
});
