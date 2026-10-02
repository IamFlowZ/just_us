/**
 * Dev-only fixture recorder for M1-04 (never run in tests). Records real Congress.gov and House
 * Clerk exchanges through M1-03's `recordingFetch`, trimmed to what the tests need, into
 * `federal/congress-gov/fixtures/` and `federal/house-clerk/fixtures/`.
 *
 *   CONGRESS_API_KEY=… node --conditions=development --import tsx \
 *     packages/ingest/src/federal/fixtures/record-federal-fixtures.ts [--only-missing]
 *
 * The key travels in the `X-Api-Key` header, so it is in no URL, no fixture name and no fixture body
 * (the script also checks every file it wrote). URLs come from the production builders, with the
 * feed window pinned at `PINNED_NOW` so replayed tests request the same hrefs. `--only-missing`
 * skips targets whose fixture file exists, so adding a target costs only its own requests.
 * Trimming only removes list entries (member lists, feed items, vote results, Clerk recorded
 * votes); it never edits a value, and `pagination.count` is kept.
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createHttpClient,
  createLogger,
  type FetchFunction,
  fixtureFileName,
  loadEnv,
  type RecordedExchange,
  recordingFetch,
  requireHttpSuccess,
} from '@just-us/shared';
import { type BillKey, billSourceId, findBillTypeByApiCode } from '../bill-types.js';
import type { CongressSession } from '../calendar.js';
import {
  billSubresourceUrl,
  billUrl,
  CONGRESS_GOV_PAGE_SIZE,
  houseVoteMembersUrl,
  houseVotesUrl,
  MEMBER_LEGISLATION_RELATIONS,
  type MemberLegislationRelation,
  memberLegislationUrl,
  memberUrl,
  stateMembersUrl,
  updatedBillsUrl,
} from '../congress-gov/congress-gov-urls.js';
import { clerkRollCallUrl } from '../house-clerk/house-clerk-urls.js';

/** The instant the feed window ends at; replayed tests use the same clock. */
export const PINNED_NOW = new Date('2026-09-26T12:00:00Z');
/** The recorded feed window: [2026-09-24T00:00:00Z, PINNED_NOW] (a watermark of 09-25 minus a day). */
export const PINNED_FEED_WINDOW = { from: new Date('2026-09-24T00:00:00Z'), to: PINNED_NOW } as const;

const CONGRESS = 119;
const STATE_CODE = 'IN';
const MINIMUM_REGISTERED_KEY_LIMIT = 1_000;
const PAGE = { offset: 0, limit: CONGRESS_GOV_PAGE_SIZE } as const;
const PAGING_TEST_PAGE_SIZE = 2;
const OTHER_VOTERS_KEPT = 5;
const OTHER_CLERK_VOTES_KEPT = 5;

const CONGRESS_GOV_DIRECTORY = fileURLToPath(new URL('../congress-gov/fixtures/', import.meta.url));
const HOUSE_CLERK_DIRECTORY = fileURLToPath(new URL('../house-clerk/fixtures/', import.meta.url));

/** Items kept on the tracked members' list pages ('HR8648', 'AMDT6575'), plus the first other-congress item. */
const MEMBER_LIST_KEEP: Readonly<Record<string, Readonly<Record<MemberLegislationRelation, readonly string[]>>>> = {
  B001307: { sponsored: ['HR8648', 'HR9663', 'HR7194'], cosponsored: ['HR10556', 'HR1266', 'HR9535', 'HR361'] },
  B001299: { sponsored: ['S5451', 'S2821', 'AMDT6575'], cosponsored: ['S3525', 'S942', 'AMDT6744', 'SRES891'] },
};

/** Bills whose full `/cosponsors` list is recorded (discovery fetches them for new cosponsorships). */
const COSPONSOR_BILLS: readonly string[] = ['HR10556', 'HR1266', 'HR9535', 'HR361', 'S3525', 'S942', 'SRES891', 'HR5103'];
/** Bills whose detail and present sub-resources are recorded (hydration). */
const HYDRATED_BILLS: readonly string[] = [
  'HR1',
  'HR9535',
  'HR361',
  'S5451',
  'HR9663',
  'HR10556',
  'HR1266',
  'S3525',
  'S942',
  'HR5103',
  // An action without `text` (M1-08 backfill).
  'S3359',
];
/** How many vote-linked bills (by source id) get hydration fixtures for the full-run test. */
const VOTE_LINKED_BILLS_HYDRATED = 2;
/** Feed items kept: tracked bills plus untracked ones, in feed order. */
const FEED_KEEP: readonly string[] = ['S5451', 'S3525', 'S942', 'HR10556', 'HR1266', 'S3257', 'S3258', 'HR2388', 'S790', 'HR7250'];
/** H.R. 1 summaries kept by version code (the 'Passed Senate' one adds nothing and is 108 KB). */
const HR1_SUMMARY_VERSION_CODES: readonly string[] = ['00', '07', '53', '49'];
/** Roll calls kept on each session's list page, and whose `/members` are recorded. */
const HOUSE_VOTE_KEEP: ReadonlyArray<{ readonly session: CongressSession; readonly rolls: readonly number[] }> = [
  { session: 2, rolls: [306, 300, 123, 100, 1] },
  { session: 1, rolls: [240, 306, 241, 2] },
];
/** `/members` recorded untrimmed (counts are tallied from every result). */
const UNTRIMMED_MEMBER_VOTES = new Set(['119-2-100']);
/** One 117th-Congress roll call, for schema compatibility. */
const OLDER_MEMBER_VOTES: ReadonlyArray<{ readonly congress: number; readonly session: CongressSession; readonly roll: number }> = [
  { congress: 117, session: 1, roll: 112 },
];
/** 2026 Clerk roll calls recorded (trimmed), then the 404 that ends a probe. */
const CLERK_YEAR = 2026;
const CLERK_ROLLS: readonly number[] = [1, 100, 123, 300, 306, 313, 314];
const CLERK_MISSING_ROLL = 315;

type JsonObject = Readonly<Record<string, unknown>>;
type Trim = (exchange: RecordedExchange) => RecordedExchange;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function arrayAt(body: JsonObject, key: string): readonly unknown[] {
  const value = body[key];
  if (!Array.isArray(value)) {
    throw new Error(`Expected an array at "${key}"`);
  }
  return value;
}

/** Replaces the JSON body with `transform(body)`; the exchange's other fields are untouched. */
function jsonTrim(transform: (body: JsonObject) => JsonObject): Trim {
  return (exchange) => {
    const parsed: unknown = JSON.parse(exchange.response.body);
    if (!isObject(parsed)) {
      throw new Error(`Expected a JSON object body from ${exchange.request.url}`);
    }
    return { ...exchange, response: { ...exchange.response, body: JSON.stringify(transform(parsed)) } };
  };
}

/** Keeps the array at `key` filtered by `keep`. */
function keepItems(key: string, keep: (item: unknown, index: number) => boolean): Trim {
  return jsonTrim((body) => ({ ...body, [key]: arrayAt(body, key).filter(keep) }));
}

/** 'HR8648' | 'AMDT6575' for a member-legislation or feed item. */
function listingKey(item: unknown): string {
  if (!isObject(item)) {
    return '';
  }
  if (typeof item['amendmentNumber'] === 'string') {
    return `AMDT${item['amendmentNumber']}`;
  }
  return `${String(item['type'] ?? '')}${String(item['number'] ?? '')}`.toUpperCase();
}

function toBillKey(label: string): BillKey {
  const match = /^([A-Z]+)(\d+)$/.exec(label);
  const type = match?.[1] === undefined ? undefined : findBillTypeByApiCode(match[1]);
  if (match?.[2] === undefined || type === undefined) {
    throw new Error(`Not a bill label: ${label}`);
  }
  return { congress: CONGRESS, type: type.code, number: Number(match[2]) };
}

/** Keeps Indiana voters plus the first few others (house-vote `/members`). */
const trimMemberVotes: Trim = jsonTrim((body) => {
  const votes = body['houseRollCallVoteMemberVotes'];
  if (!isObject(votes)) {
    throw new Error('Expected houseRollCallVoteMemberVotes');
  }
  let others = 0;
  const results = arrayAt(votes, 'results').filter((result) => {
    if (isObject(result) && result['voteState'] === STATE_CODE) {
      return true;
    }
    others += 1;
    return others <= OTHER_VOTERS_KEPT;
  });
  return { ...body, houseRollCallVoteMemberVotes: { ...votes, results } };
});

/** Keeps Indiana `<recorded-vote>` lines plus the first few others (one element per line in Clerk XML). */
const trimClerkXml: Trim = (exchange) => {
  let others = 0;
  const lines = exchange.response.body.split('\n').filter((line) => {
    if (!line.startsWith('<recorded-vote>')) {
      return true;
    }
    if (line.includes(`state="${STATE_CODE}"`)) {
      return true;
    }
    others += 1;
    return others <= OTHER_CLERK_VOTES_KEPT;
  });
  return { ...exchange, response: { ...exchange.response, body: lines.join('\n') } };
};

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger({ level: env.LOG_LEVEL, bindings: { component: 'record-federal-fixtures' } });
  const apiKey = env.CONGRESS_API_KEY;
  if (apiKey === undefined) {
    throw new Error('CONGRESS_API_KEY is required to record fixtures (DEMO_KEY allows 10 requests/hour)');
  }
  const onlyMissing = process.argv.includes('--only-missing');
  const trims = new Map<string, Trim>();
  const directoryFor = (url: URL): string =>
    url.hostname === 'clerk.house.gov' ? HOUSE_CLERK_DIRECTORY : CONGRESS_GOV_DIRECTORY;
  const fetch: FetchFunction = (url, init) =>
    recordingFetch({ directory: directoryFor(url), trim: trims.get(url.href) })(url, init);
  const http = createHttpClient({ fetch, logger });
  const headers = { 'X-Api-Key': apiKey.reveal() };
  let requests = 0;
  let verifiedKey = false;

  /** Records one exchange (unless it exists and --only-missing) and returns its parsed JSON body. */
  const recordJson = async (url: URL, trim?: Trim): Promise<JsonObject> => {
    const file = join(directoryFor(url), fixtureFileName('GET', url));
    if (trim !== undefined) {
      trims.set(url.href, trim);
    }
    if (onlyMissing && existsSync(file)) {
      const stored: unknown = JSON.parse(await readFile(file, 'utf8'));
      const body = isObject(stored) && isObject(stored['response']) ? stored['response']['body'] : undefined;
      const parsed: unknown = typeof body === 'string' ? JSON.parse(body) : undefined;
      if (!isObject(parsed)) {
        throw new Error(`Unreadable fixture ${file}`);
      }
      return parsed;
    }
    const { value, meta } = requireHttpSuccess(await http.getText(url, { headers }));
    requests += 1;
    if (!verifiedKey) {
      const limit = Number(meta.headers['x-ratelimit-limit'] ?? '0');
      if (limit < MINIMUM_REGISTERED_KEY_LIMIT) {
        throw new Error(`x-ratelimit-limit is ${limit}: the X-Api-Key header was not accepted as a registered key`);
      }
      verifiedKey = true;
    }
    const parsed: unknown = JSON.parse(value);
    if (!isObject(parsed)) {
      throw new Error(`Expected a JSON object from ${meta.endpoint}`);
    }
    return parsed;
  };

  const recordClerk = async (roll: number, trim: Trim | undefined): Promise<void> => {
    const url = clerkRollCallUrl(CLERK_YEAR, roll);
    if (trim !== undefined) {
      trims.set(url.href, trim);
    }
    if (onlyMissing && existsSync(join(HOUSE_CLERK_DIRECTORY, fixtureFileName('GET', url)))) {
      return;
    }
    await http.getText(url);
    requests += 1;
  };

  // 1. The delegation and each member's detail.
  const memberList = await recordJson(stateMembersUrl(CONGRESS, STATE_CODE, PAGE));
  const bioguideIds = arrayAt(memberList, 'members')
    .map((member) => (isObject(member) ? String(member['bioguideId']) : ''))
    .toSorted();
  for (const bioguideId of bioguideIds) {
    await recordJson(memberUrl(bioguideId));
  }

  // 2. Every member's legislation lists, page 0: tracked picks + the first other-congress item +
  //    cosponsored bills whose /cosponsors are recorded.
  const recordedCosponsorBills = new Set(COSPONSOR_BILLS);
  for (const bioguideId of bioguideIds) {
    for (const relation of MEMBER_LEGISLATION_RELATIONS) {
      const explicit = new Set(MEMBER_LIST_KEEP[bioguideId]?.[relation] ?? []);
      let keptOtherCongress = false;
      const keep = (item: unknown): boolean => {
        const key = listingKey(item);
        if (explicit.has(key) || (relation === 'cosponsored' && recordedCosponsorBills.has(key))) {
          return true;
        }
        if (!keptOtherCongress && isObject(item) && item['congress'] !== CONGRESS) {
          keptOtherCongress = true;
          return true;
        }
        return false;
      };
      const body = await recordJson(
        memberLegislationUrl(bioguideId, relation, PAGE),
        keepItems(`${relation}Legislation`, keep),
      );
      const kept = new Set(arrayAt(body, `${relation}Legislation`).map(listingKey));
      const missing = [...explicit].filter((key) => !kept.has(key));
      if (missing.length > 0) {
        logger.warn({ bioguideId, relation, missing }, 'kept items not on the recorded page');
      }
    }
  }

  // 3. The bill update feed for the pinned window.
  const feedKeep = new Set(FEED_KEEP);
  await recordJson(updatedBillsUrl(CONGRESS, PINNED_FEED_WINDOW, PAGE), keepItems('bills', (item) => feedKeep.has(listingKey(item))));

  // 4. House votes: trimmed list pages and each kept roll call's /members.
  const voteLinkedBills = new Set<string>();
  const recordMemberVotes = async (congress: number, session: CongressSession, roll: number): Promise<void> => {
    const untrimmed = UNTRIMMED_MEMBER_VOTES.has(`${congress}-${session}-${roll}`);
    const body = await recordJson(houseVoteMembersUrl(congress, session, roll), untrimmed ? undefined : trimMemberVotes);
    const votes = body['houseRollCallVoteMemberVotes'];
    if (congress === CONGRESS && isObject(votes)) {
      const type = typeof votes['legislationType'] === 'string' ? findBillTypeByApiCode(votes['legislationType']) : undefined;
      if (type !== undefined && typeof votes['legislationNumber'] === 'string') {
        voteLinkedBills.add(billSourceId({ congress, type: type.code, number: Number(votes['legislationNumber']) }));
      }
    }
  };
  for (const { session, rolls } of HOUSE_VOTE_KEEP) {
    const keepRolls = new Set(rolls);
    await recordJson(
      houseVotesUrl(CONGRESS, session, PAGE),
      keepItems('houseRollCallVotes', (item) => isObject(item) && keepRolls.has(Number(item['rollCallNumber']))),
    );
    for (const roll of rolls) {
      await recordMemberVotes(CONGRESS, session, roll);
    }
  }
  for (const { congress, session, roll } of OLDER_MEMBER_VOTES) {
    await recordMemberVotes(congress, session, roll);
  }

  // 5. Bills: cosponsors at discovery, hydration sets, paging fixtures.
  for (const label of COSPONSOR_BILLS) {
    await recordJson(billSubresourceUrl(toBillKey(label), 'cosponsors', PAGE));
  }
  const voteLinkedHydrated = [...voteLinkedBills].toSorted().slice(0, VOTE_LINKED_BILLS_HYDRATED);
  const hydrationKeys: readonly BillKey[] = [
    ...HYDRATED_BILLS.map(toBillKey),
    ...voteLinkedHydrated.map((sourceId) => {
      const [congressText = '', type = '', numberText = ''] = sourceId.split('-');
      const entry = findBillTypeByApiCode(type);
      if (entry === undefined) {
        throw new Error(`Unexpected vote-linked bill ${sourceId}`);
      }
      return { congress: Number(congressText), type: entry.code, number: Number(numberText) };
    }),
  ];
  for (const key of hydrationKeys) {
    const detail = await recordJson(billUrl(key));
    const bill = detail['bill'];
    if (!isObject(bill)) {
      throw new Error(`No bill in the detail of ${billSourceId(key)}`);
    }
    const countOf = (container: string): number => {
      const value = bill[container];
      return isObject(value) && typeof value['count'] === 'number' ? value['count'] : 0;
    };
    if (isObject(bill['cosponsors'])) {
      await recordJson(billSubresourceUrl(key, 'cosponsors', PAGE));
    }
    if (countOf('actions') > 0) {
      await recordJson(billSubresourceUrl(key, 'actions', PAGE));
    }
    if (countOf('textVersions') > 0) {
      await recordJson(billSubresourceUrl(key, 'text', PAGE));
    }
    if (countOf('summaries') > 0) {
      const isHr1 = billSourceId(key) === '119-hr-1';
      const keepCodes = new Set(HR1_SUMMARY_VERSION_CODES);
      await recordJson(
        billSubresourceUrl(key, 'summaries', PAGE),
        isHr1 ? keepItems('summaries', (item) => isObject(item) && keepCodes.has(String(item['versionCode']))) : undefined,
      );
    }
  }
  const pagingKey = toBillKey('HR5103');
  await recordJson(billSubresourceUrl(pagingKey, 'cosponsors', { offset: 0, limit: PAGING_TEST_PAGE_SIZE }));
  await recordJson(billSubresourceUrl(pagingKey, 'cosponsors', { offset: PAGING_TEST_PAGE_SIZE, limit: PAGING_TEST_PAGE_SIZE }));

  // 6. House Clerk XML (trimmed) and the 404 that ends a probe.
  for (const roll of CLERK_ROLLS) {
    await recordClerk(roll, trimClerkXml);
  }
  await recordClerk(CLERK_MISSING_ROLL, undefined);

  // Defence in depth: the key must not appear in anything written.
  const key = apiKey.reveal();
  for (const directory of [CONGRESS_GOV_DIRECTORY, HOUSE_CLERK_DIRECTORY]) {
    for (const name of await readdir(directory)) {
      if ((await readFile(join(directory, name), 'utf8')).includes(key)) {
        throw new Error(`Fixture ${name} contains the API key; delete it and fix the recorder`);
      }
    }
  }
  logger.info({ requests, voteLinkedBills: [...voteLinkedBills].toSorted(), voteLinkedHydrated }, 'fixtures recorded');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
