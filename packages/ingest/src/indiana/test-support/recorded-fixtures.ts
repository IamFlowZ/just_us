/**
 * Test support (never imported by production code): the exchanges recorded live on 2026-09-27
 * (client/fixtures) parsed into DTOs, a replaying Open States client, and a voter directory built
 * from the recorded roster.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TermDateSource } from '@just-us/db';
import {
  createHttpClient,
  createSecret,
  type DailyBudgetPersistence,
  type FetchFunction,
  type HttpClient,
  instantClock,
  KNOWN_HOSTS,
  recordedExchangeSchema,
  replayFetch,
} from '@just-us/shared';
import { z } from 'zod';
import {
  type OpenStatesBillDto,
  type OpenStatesJurisdictionDto,
  type OpenStatesPersonDto,
  openStatesBillSchema,
  openStatesJurisdictionSchema,
  openStatesPageEnvelopeSchema,
  openStatesPersonSchema,
} from '../client/dtos.js';
import { createOpenStatesClient, type OpenStatesClient } from '../client/open-states-client.js';
import { mapPerson } from '../map/map-person.js';
import {
  buildVoterDirectory,
  type VoterDirectory,
  type VoterDirectoryEntry,
} from '../resolve/voter-directory.js';

/** Recorded Open States exchanges. */
export const CLIENT_FIXTURES_DIRECTORY = join(import.meta.dirname, '..', 'client', 'fixtures');
/** The real 2026 export trimmed to HB 1065, HB 1032 and SB 164 (ZIP_STORED, as exported). */
export const BULK_TRIMMED_ARCHIVE_PATH = join(
  import.meta.dirname,
  '..',
  'bulk',
  'fixtures',
  'in-2026-csv-trimmed.zip',
);
/** When the recordings were made (the bills pages' fetch time in tests). */
export const RECORDED_AT = '2026-09-27T23:17:00.000Z';
/** A test API key; never a real one. */
export const TEST_API_KEY = createSecret('OPENSTATES_API_KEY', 'test-key-not-real');
/** The identifiers of the recorded `identifier=` page, in request order. */
export const RECORDED_BILL_IDENTIFIERS = ['HB 1065', 'HB 1032', 'SB 164'] as const;
/**
 * The identifiers of the `identifier=` page recorded live on 2026-12-08 for M2-11 (votes trimmed to
 * the first per bill): HB 1001 (six versions, 2,919-character digest), HB 1273 (a mid-sentence line
 * wrap), SB 40 (`"None"` on a vehicle bill), HR 1 (a one-line resolution digest), HR 15 (no abstract
 * at all) and HCR 16 (a wrapped resolution digest).
 */
export const RECORDED_DIGEST_EDGE_IDENTIFIERS = [
  'HB 1001',
  'HB 1273',
  'SB 40',
  'HR 1',
  'HR 15',
  'HCR 16',
] as const;
/**
 * M2-14: the stored payloads of vote `in:2026:senate:rc:2` (SCR 1, 2025-11-18, 50 positions) and its
 * bill, read from dev `bills.raw` / `votes.raw` (no new request). "Johnson" carries Rep. Blake
 * Johnson's (House) id, as upstream has sent since the 2026-12-11 refresh; "Zay" is the former member
 * with no terms.
 */
export const STORED_SENATE_VOTE_FIXTURE_PATH = join(
  import.meta.dirname,
  '..',
  'map',
  'fixtures',
  'stored-in-2026-senate-rc-2.json',
);
/** The vote key of {@link STORED_SENATE_VOTE_FIXTURE_PATH}. */
export const STORED_SENATE_VOTE_KEY = 'in:2026:senate:rc:2';
/** Tyler Johnson (SD 14) in the recorded roster. */
export const RECORDED_TYLER_JOHNSON_ID = 'ocd-person/5e19b0fa-7bdc-4732-826c-adf5fbad4e21';
/** Blake Johnson (HD 100) in the recorded roster. */
export const RECORDED_BLAKE_JOHNSON_ID = 'ocd-person/5fd5f8d8-b47c-4b69-ba1a-d89f0fb106a7';

const storedSenateVoteFixtureSchema = z.object({
  version: z.literal(1),
  recordedAt: z.string(),
  recordedFrom: z.string(),
  bill: z.record(z.string(), z.unknown()),
  vote: z.unknown(),
});

/**
 * SCR 1 with its one stored Senate vote, parsed through the live bill DTO schema, so the fixture is
 * checked against the same zod boundary as API responses. The recording time is `recordedAt`.
 */
export function recordedStoredSenateVoteBill(): {
  readonly bill: OpenStatesBillDto;
  readonly recordedAt: string;
} {
  const fixture = storedSenateVoteFixtureSchema.parse(
    JSON.parse(readFileSync(STORED_SENATE_VOTE_FIXTURE_PATH, 'utf8')),
  );
  return {
    bill: openStatesBillSchema.parse({ ...fixture.bill, votes: [fixture.vote] }),
    recordedAt: fixture.recordedAt,
  };
}

/** The former member referenced by HB 1032's Senate roll call (hydrated by id). */
export const RECORDED_FORMER_MEMBER_ID = 'ocd-person/85c3a6e4-8292-4e3f-a8f4-475aede6b9d6';

interface RecordedPage {
  readonly url: URL;
  readonly results: readonly unknown[];
}

function readRecordedPages(): readonly RecordedPage[] {
  return readdirSync(CLIENT_FIXTURES_DIRECTORY)
    .filter((file) => file.endsWith('.json'))
    .map((file) => {
      const exchange = recordedExchangeSchema.parse(
        JSON.parse(readFileSync(join(CLIENT_FIXTURES_DIRECTORY, file), 'utf8')),
      );
      const body: unknown = JSON.parse(exchange.response.body);
      const envelope = openStatesPageEnvelopeSchema.safeParse(body);
      return {
        url: new URL(exchange.request.url),
        results: envelope.success ? envelope.data.results : [body],
      };
    });
}

/** The recorded jurisdiction (2009–2026 sessions, CSV downloads). */
export function recordedJurisdiction(): OpenStatesJurisdictionDto {
  const page = readRecordedPages().find((candidate) =>
    candidate.url.pathname.startsWith('/jurisdictions/'),
  );
  return openStatesJurisdictionSchema.parse(page?.results[0]);
}

/** All 153 people of the recorded current roster (150 legislators, 3 executives), page order. */
export function recordedCurrentPeople(): readonly OpenStatesPersonDto[] {
  return readRecordedPages()
    .filter((page) => page.url.pathname === '/people' && page.url.searchParams.has('jurisdiction'))
    .sort(
      (left, right) =>
        Number(left.url.searchParams.get('page')) - Number(right.url.searchParams.get('page')),
    )
    .flatMap((page) => page.results.map((result) => openStatesPersonSchema.parse(result)));
}

/**
 * A small slice of the recorded roster for tests where the full 150 is not the point: the first
 * `count` legislators (executives excluded) plus anyone named in `alwaysInclude`.
 */
export function recordedRosterSlice(
  count: number,
  alwaysInclude: readonly string[] = [],
): readonly OpenStatesPersonDto[] {
  const legislators = recordedCurrentPeople().filter(
    (person) =>
      person.current_role?.org_classification === 'upper' ||
      person.current_role?.org_classification === 'lower',
  );
  const included = new Set(alwaysInclude);
  return [
    ...legislators.filter((person) => included.has(person.id)),
    ...legislators.filter((person) => !included.has(person.id)).slice(0, count),
  ];
}

/** The recorded `/people?id=` page (Andy Zay, a former senator). */
export function recordedReferencedPeople(): readonly OpenStatesPersonDto[] {
  return readRecordedPages()
    .filter((page) => page.url.pathname === '/people' && page.url.searchParams.has('id'))
    .flatMap((page) => page.results.map((result) => openStatesPersonSchema.parse(result)));
}

/** Which recorded bills page. */
export type RecordedBillsPage =
  | 'identifiers'
  | 'digest-edges'
  | 'updated-since'
  | 'action-since'
  | 'session-1'
  | 'session-2';

function matchesBillsPage(url: URL, page: RecordedBillsPage): boolean {
  const parameters = url.searchParams;
  switch (page) {
    case 'identifiers':
      return parameters.getAll('identifier').includes(RECORDED_BILL_IDENTIFIERS[0]);
    case 'digest-edges':
      return parameters.getAll('identifier').includes(RECORDED_DIGEST_EDGE_IDENTIFIERS[0]);
    case 'updated-since':
      return parameters.has('updated_since');
    case 'action-since':
      return parameters.has('action_since');
    case 'session-1':
    case 'session-2':
      return (
        !parameters.has('identifier') &&
        !parameters.has('updated_since') &&
        !parameters.has('action_since') &&
        parameters.get('page') === page.slice(-1)
      );
  }
}

/** The bills of one recorded bills page, parsed. */
export function recordedBills(page: RecordedBillsPage): readonly OpenStatesBillDto[] {
  return readRecordedPages()
    .filter(
      (candidate) => candidate.url.pathname === '/bills' && matchesBillsPage(candidate.url, page),
    )
    .flatMap((candidate) => candidate.results.map((result) => openStatesBillSchema.parse(result)));
}

/** One recorded bill by identifier (from the `identifier=` page). */
export function recordedBill(
  identifier: (typeof RECORDED_BILL_IDENTIFIERS)[number],
): OpenStatesBillDto {
  const bill = recordedBills('identifiers').find(
    (candidate) => candidate.identifier === identifier,
  );
  if (bill === undefined) {
    throw new Error(`No recorded bill ${identifier}`);
  }
  return bill;
}

/** One bill of the M2-11 digest edge page by identifier. */
export function recordedDigestEdgeBill(
  identifier: (typeof RECORDED_DIGEST_EDGE_IDENTIFIERS)[number],
): OpenStatesBillDto {
  const bill = recordedBills('digest-edges').find(
    (candidate) => candidate.identifier === identifier,
  );
  if (bill === undefined) {
    throw new Error(`No recorded digest edge bill ${identifier}`);
  }
  return bill;
}

/**
 * A directory from the recorded roster, as the loader would build it after a first sync: one entry
 * per legislator with a synthetic legislator id `L:<person id>`, its seat's chamber, and one open
 * term from `termStartOn` whose start source is `termStartSource` (default 'derived', a sync lower bound).
 */
export function recordedDirectoryEntries(
  termStartOn = '2025-11-18',
  termStartSource: TermDateSource = 'derived',
): readonly VoterDirectoryEntry[] {
  return recordedCurrentPeople().flatMap((person): VoterDirectoryEntry[] => {
    const mapped = mapPerson(person, 'current');
    if (mapped.kind !== 'legislator') {
      return [];
    }
    const seat = mapped.draft.seat;
    return [
      {
        legislatorId: `L:${person.id}`,
        personIds: [person.id],
        displayName: person.name,
        givenName: mapped.draft.row.givenName,
        familyName: mapped.draft.row.familyName,
        otherNames: person.other_names.map((otherName) => otherName.name),
        chambers: seat === null ? [] : [seat.chamber],
        terms:
          seat === null
            ? []
            : [
                {
                  chamber: seat.chamber,
                  startOn: termStartOn,
                  endOn: null,
                  startSource: termStartSource,
                },
              ],
        slug: null,
      },
    ];
  });
}

/** {@link recordedDirectoryEntries} indexed. */
export function recordedDirectory(termStartOn?: string): VoterDirectory {
  return buildVoterDirectory(recordedDirectoryEntries(termStartOn));
}

/** The legislator id `recordedDirectoryEntries` gives a person. */
export function recordedLegislatorId(personId: string): string {
  return `L:${personId}`;
}

/** A replaying HttpClient + Open States client, and the requests it made (URLs, headers). */
export interface ReplayingOpenStates {
  readonly http: HttpClient;
  readonly openStates: OpenStatesClient;
  readonly requests: () => readonly { readonly url: URL; readonly headers: Headers }[];
}

/**
 * Replays the recorded exchanges (never the network). Waits are instant (instantClock), so the
 * rate limiter runs without slowing tests. `dailyBudget` overrides the Open States limit.
 */
export function createReplayingOpenStates(
  options: {
    readonly dailyBudget?: number;
    readonly budgetPersistence?: DailyBudgetPersistence;
    readonly startAt?: number;
  } = {},
): ReplayingOpenStates {
  const replay = replayFetch({ directory: CLIENT_FIXTURES_DIRECTORY });
  const requests: { url: URL; headers: Headers }[] = [];
  const fetch: FetchFunction = (url, init) => {
    requests.push({ url, headers: new Headers(init.headers) });
    return replay(url, init);
  };
  const http = createHttpClient({
    fetch,
    clock: instantClock(options.startAt ?? Date.parse(RECORDED_AT)),
    hosts:
      options.dailyBudget === undefined
        ? undefined
        : { [KNOWN_HOSTS.openStates]: { dailyBudget: options.dailyBudget } },
    dailyBudgets:
      options.budgetPersistence === undefined
        ? undefined
        : { [KNOWN_HOSTS.openStates]: options.budgetPersistence },
  });
  return {
    http,
    openStates: createOpenStatesClient({ http, apiKey: TEST_API_KEY }),
    requests: () => requests,
  };
}
