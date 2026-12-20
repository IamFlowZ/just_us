/**
 * `just web-record-bill-fixtures`: records BillPageView JSON for the bill page's representative
 * bills (M2-07 §8.3) from the DEV database as the read-only web role, through M2-05's
 * readBillPages. Refuses any database not named `justus`. A missing slug stops the recorder.
 * Trimming only ever drops whole array elements (the newest 20 actions are kept where the table says
 * so), never text inside a field, and the file's header records it.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDatabaseConnectionString } from '@just-us/db';
import { orderActionsNewestFirst } from '../src/server/bill-page/bill-page-model.js';
import { createBuildDatabase } from '../src/server/build-database.js';
import type { BillPageView } from '../src/server/read-models/bill-page-view.js';
import { readBillPages } from '../src/server/read-models/read-bill-pages.js';
import { loadWebEnvironment } from '../src/server/web-environment.js';
import {
  BILL_PAGE_FIXTURE_SLUGS,
  type BillPageFixtureHeader,
} from '../src/testing/bill-page-fixture-slugs.js';
import { runWebScript } from './run-web-script.js';

const DEV_DATABASE_NAME = 'justus';
const FIXTURES_DIRECTORY = fileURLToPath(
  new URL('../src/server/bill-page/fixtures/', import.meta.url),
);
/** Fixtures whose action history is cut to the newest this many (design §8.3 table). */
const TRIMMED_ACTION_COUNT = 20;
const ACTION_TRIMMED_SLUGS: ReadonlySet<string> = new Set(['hr-7567-119', 'hr-275-119']);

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

/** Keeps the newest TRIMMED_ACTION_COUNT actions (whole elements, source order kept). */
function trimActions(view: BillPageView): {
  readonly view: BillPageView;
  readonly trimmed: BillPageFixtureHeader['trimmed'];
} {
  if (!ACTION_TRIMMED_SLUGS.has(view.slug) || view.actions.length <= TRIMMED_ACTION_COUNT) {
    return { view, trimmed: null };
  }
  const kept = new Set(
    orderActionsNewestFirst(view.routeKey.level, view.actions).slice(0, TRIMMED_ACTION_COUNT),
  );
  return {
    view: { ...view, actions: view.actions.filter((action) => kept.has(action)) },
    trimmed: { actions: [view.actions.length, TRIMMED_ACTION_COUNT] },
  };
}

runWebScript(async () => {
  const environment = loadWebEnvironment();
  const { databaseName } = parseDatabaseConnectionString(environment.WEB_DATABASE_URL.reveal());
  if (databaseName !== DEV_DATABASE_NAME) {
    throw new Error(
      `Fixtures are recorded from the dev database "${DEV_DATABASE_NAME}" only; WEB_DATABASE_URL names "${databaseName}".`,
    );
  }
  const database = await createBuildDatabase(environment);
  const views = await readBillPages(database, { kind: 'keys', keys: BILL_PAGE_FIXTURE_SLUGS });
  const found = new Set(views.map((view) => view.slug));
  const missing = BILL_PAGE_FIXTURE_SLUGS.filter((slug) => !found.has(slug));
  if (missing.length > 0) {
    throw new Error(
      `bills not found in ${DEV_DATABASE_NAME}: ${missing.join(', ')}. Pick a replacement with the same case and record it on the card.`,
    );
  }
  await mkdir(FIXTURES_DIRECTORY, { recursive: true });
  const recordedAt = new Date().toISOString();
  for (const recorded of views) {
    const { view, trimmed } = trimActions(recorded);
    const header: BillPageFixtureHeader = { recordedAt, database: DEV_DATABASE_NAME, trimmed };
    const fileName = `${view.slug}.json`;
    await writeFile(
      join(FIXTURES_DIRECTORY, fileName),
      `${JSON.stringify(sortKeysDeep({ header, view }), null, 2)}\n`,
      'utf8',
    );
    console.error(`wrote ${fileName}`);
  }
});
