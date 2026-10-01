/**
 * Dev script: records the M1-05 fixtures (design §8) through the shared client and
 * `recordingFetch`, so every file is a real exchange in the M1-03 fixture format. Never run by
 * tests; run by hand when a fixture must be refreshed:
 *
 *   node --conditions=development --import tsx packages/ingest/src/federal/senate/record-senate-fixtures.ts
 *
 * Requests go out sequentially at the senate.gov host policy (2 req/s). Every full document is
 * validated against the production schema BEFORE trimming (the client parses the untrimmed
 * response), so the schemas are proven on complete live files: 244 + 659 + 292 menu entries, 100
 * senators, 539 congress-legislators records. Trimming only removes whole blocks; kept blocks are
 * byte-identical to the source. Details are never trimmed (the tally check needs all 100 members).
 */
import {
  createHttpClient,
  createLogger,
  type FetchFunction,
  type HttpResult,
  type RecordedExchange,
  recordingFetch,
} from '@just-us/shared';
import { z } from 'zod';
import {
  CONGRESS_LEGISLATORS_CURRENT_URL,
  currentLegislatorsSchema,
} from '../../crosswalk/congress-legislators-schema.js';
import {
  CVC_MEMBER_DATA_ARRAY_PATHS,
  cvcMemberDataDocumentSchema,
} from './cvc-member-data-schema.js';
import { ROLL_CALL_VOTE_ARRAY_PATHS, rollCallVoteDocumentSchema } from './roll-call-vote-schema.js';
import {
  CVC_MEMBER_DATA_URL,
  formatPaddedVoteNumber,
  ROLL_CALL_VOTE_NOT_AVAILABLE_URL,
  rollCallVoteUrl,
  voteMenuUrl,
} from './senate-gov-urls.js';
import type { CongressSession } from './support/calendar.js';
import {
  CROSSWALK_FIXTURE_DIRECTORY,
  CROSSWALK_FIXTURE_HOST,
  SENATE_FIXTURE_DIRECTORY,
} from './testing/fixture-directories.js';
import { VOTE_MENU_ARRAY_PATHS, voteMenuDocumentSchema } from './vote-menu-schema.js';

interface SessionRef {
  readonly congress: number;
  readonly session: CongressSession;
}

/** Menus and the vote numbers each keeps (design §8). */
export const RECORDED_MENUS = [
  { congress: 119, session: 2, keep: [9, 50, 73, 225, 228, 241, 242, 244] },
  { congress: 119, session: 1, keep: [15] },
  // 00216 is a secret-session entry (<vote data_available="no">) kept on purpose.
  { congress: 116, session: 2, keep: [1, 216, 288, 289, 290, 291, 292] },
] as const satisfies ReadonlyArray<SessionRef & { readonly keep: readonly number[] }>;

/** Roll-call details recorded whole. */
export const RECORDED_ROLL_CALL_VOTES = [
  { congress: 119, session: 2, voteNumbers: [9, 50, 73, 225, 228, 241, 242, 244] },
  { congress: 119, session: 1, voteNumbers: [15] },
  { congress: 116, session: 2, voteNumbers: [33, 292] },
] as const satisfies ReadonlyArray<SessionRef & { readonly voteNumbers: readonly number[] }>;

/** A vote number with no detail: senate.gov answers 301 to the not-available page. */
export const UNPUBLISHED_ROLL_CALL_VOTE = { congress: 119, session: 2, voteNumber: 999 } as const;

/** Menus that do not exist yet: 302 to file_not_found.htm. */
export const MISSING_MENUS = [
  { congress: 120, session: 1 },
  { congress: 120, session: 2 },
] as const satisfies ReadonlyArray<SessionRef>;

/** cvc senators kept: Young, Banks (Indiana), Alsobrooks (untracked, first in the file), Armstrong. */
export const RECORDED_CVC_LIS_IDS = ['S391', 'S429', 'S428', 'S440'] as const;

/** congress-legislators records kept: the 11 Indiana members plus Alsobrooks and Armstrong. */
export const RECORDED_CONGRESS_LEGISLATORS_BIOGUIDE_IDS = [
  'Y000064',
  'B001299',
  'M001214',
  'Y000067',
  'S001188',
  'B001307',
  'S000929',
  'S001229',
  'C001072',
  'M001233',
  'H001093',
  'A000382',
  'A000383',
] as const;

/** `<vote>` or `<vote data_available="no">`, never `<vote_number>` / `<votes>`. */
const MENU_VOTE_BLOCK_PATTERN = /[ \t]*<vote(?:\s[^>]*)?>[\s\S]*?<\/vote>[ \t]*\r?\n?/g;
const MENU_VOTE_NUMBER_PATTERN = /<vote_number>(\d+)<\/vote_number>/;
const CVC_SENATOR_BLOCK_PATTERN =
  /[ \t]*<senator lis_member_id="(S\d+)">[\s\S]*?<\/senator>[ \t]*\r?\n?/g;
const JSON_INDENT = 2;
/** The body changed length, so the recorded header would lie about it. */
const TRIMMED_BODY_DROPPED_HEADERS: ReadonlySet<string> = new Set(['content-length']);

/** Removes every block matched by `pattern` whose kept-test fails; asserts the expected count was kept. */
function keepMatchingBlocks(input: {
  readonly text: string;
  readonly pattern: RegExp;
  readonly keyOf: (block: string) => string | undefined;
  readonly keep: ReadonlySet<string>;
  readonly description: string;
}): string {
  const kept = new Set<string>();
  const trimmed = input.text.replace(input.pattern, (block) => {
    const key = input.keyOf(block);
    if (key !== undefined && input.keep.has(key)) {
      kept.add(key);
      return block;
    }
    return '';
  });
  const missing = [...input.keep].filter((key) => !kept.has(key));
  if (missing.length > 0) {
    throw new Error(`${input.description}: expected blocks not found: ${missing.join(', ')}`);
  }
  return trimmed;
}

function withTrimmedBody(exchange: RecordedExchange, body: string): RecordedExchange {
  const headers = Object.fromEntries(
    Object.entries(exchange.response.headers).filter(
      ([name]) => !TRIMMED_BODY_DROPPED_HEADERS.has(name.toLowerCase()),
    ),
  );
  return { ...exchange, response: { ...exchange.response, headers, body } };
}

function menuTrim(keep: readonly number[]): (exchange: RecordedExchange) => RecordedExchange {
  const keepPadded = new Set(keep.map(formatPaddedVoteNumber));
  return (exchange) =>
    withTrimmedBody(
      exchange,
      keepMatchingBlocks({
        text: exchange.response.body,
        pattern: MENU_VOTE_BLOCK_PATTERN,
        keyOf: (block) => MENU_VOTE_NUMBER_PATTERN.exec(block)?.[1],
        keep: keepPadded,
        description: exchange.request.url,
      }),
    );
}

function cvcTrim(exchange: RecordedExchange): RecordedExchange {
  return withTrimmedBody(
    exchange,
    keepMatchingBlocks({
      text: exchange.response.body,
      pattern: CVC_SENATOR_BLOCK_PATTERN,
      keyOf: (block) => /lis_member_id="(S\d+)"/.exec(block)?.[1],
      keep: new Set(RECORDED_CVC_LIS_IDS),
      description: exchange.request.url,
    }),
  );
}

const congressLegislatorsRecordKeySchema = z.array(
  z.looseObject({ id: z.looseObject({ bioguide: z.string() }) }),
);

function congressLegislatorsTrim(exchange: RecordedExchange): RecordedExchange {
  const records = congressLegislatorsRecordKeySchema.parse(JSON.parse(exchange.response.body));
  const keep: ReadonlySet<string> = new Set(RECORDED_CONGRESS_LEGISLATORS_BIOGUIDE_IDS);
  const kept = records.filter((record) => keep.has(record.id.bioguide));
  if (kept.length !== keep.size) {
    throw new Error(`congress-legislators: kept ${kept.length} of ${keep.size} records`);
  }
  return withTrimmedBody(exchange, `${JSON.stringify(kept, null, JSON_INDENT)}\n`);
}

/** The trim for one URL, or undefined to record it whole. */
function trimFor(url: string): ((exchange: RecordedExchange) => RecordedExchange) | undefined {
  const menu = RECORDED_MENUS.find(
    (candidate) => voteMenuUrl(candidate.congress, candidate.session).href === url,
  );
  if (menu !== undefined) {
    return menuTrim(menu.keep);
  }
  if (url === CVC_MEMBER_DATA_URL) {
    return cvcTrim;
  }
  if (url === CONGRESS_LEGISLATORS_CURRENT_URL) {
    return congressLegislatorsTrim;
  }
  return undefined;
}

function trimExchange(exchange: RecordedExchange): RecordedExchange {
  // Redirects and other bodiless responses are recorded as they are.
  if (exchange.response.bodyEncoding !== 'utf8' || exchange.response.status !== 200) {
    return exchange;
  }
  return trimFor(exchange.request.url)?.(exchange) ?? exchange;
}

function describe<T>(result: HttpResult<T>): string {
  return result.ok
    ? `${result.value.meta.status} fetched`
    : `${result.error.meta.status} ${result.error.kind}`;
}

async function recordFixtures(): Promise<void> {
  const logger = createLogger({ stream: 'stderr', bindings: { script: 'record-senate-fixtures' } });
  const senateFetch = recordingFetch({ directory: SENATE_FIXTURE_DIRECTORY, trim: trimExchange });
  const crosswalkFetch = recordingFetch({
    directory: CROSSWALK_FIXTURE_DIRECTORY,
    trim: trimExchange,
  });
  const fetchByHost: FetchFunction = (url, init) =>
    url.hostname === CROSSWALK_FIXTURE_HOST ? crosswalkFetch(url, init) : senateFetch(url, init);
  const http = createHttpClient({ fetch: fetchByHost, logger });

  for (const menu of [...RECORDED_MENUS, ...MISSING_MENUS]) {
    const url = voteMenuUrl(menu.congress, menu.session);
    const result = await http.getXml(url, voteMenuDocumentSchema, {
      xml: { arrayPaths: VOTE_MENU_ARRAY_PATHS },
    });
    logger.info({ url: url.href, outcome: describe(result) }, 'recorded menu');
  }
  for (const group of RECORDED_ROLL_CALL_VOTES) {
    for (const voteNumber of group.voteNumbers) {
      const url = rollCallVoteUrl(group.congress, group.session, voteNumber);
      const result = await http.getXml(url, rollCallVoteDocumentSchema, {
        xml: { arrayPaths: ROLL_CALL_VOTE_ARRAY_PATHS },
      });
      logger.info({ url: url.href, outcome: describe(result) }, 'recorded roll call');
    }
  }
  const unpublished = rollCallVoteUrl(
    UNPUBLISHED_ROLL_CALL_VOTE.congress,
    UNPUBLISHED_ROLL_CALL_VOTE.session,
    UNPUBLISHED_ROLL_CALL_VOTE.voteNumber,
  );
  logger.info(
    {
      url: unpublished.href,
      outcome: describe(
        await http.getXml(unpublished, rollCallVoteDocumentSchema, {
          xml: { arrayPaths: ROLL_CALL_VOTE_ARRAY_PATHS },
        }),
      ),
    },
    'recorded unpublished roll call',
  );
  const notAvailablePage = new URL(ROLL_CALL_VOTE_NOT_AVAILABLE_URL);
  logger.info(
    { url: notAvailablePage.href, outcome: describe(await http.getText(notAvailablePage)) },
    'recorded not-available page',
  );
  const cvc = new URL(CVC_MEMBER_DATA_URL);
  logger.info(
    {
      url: cvc.href,
      outcome: describe(
        await http.getXml(cvc, cvcMemberDataDocumentSchema, {
          xml: { arrayPaths: CVC_MEMBER_DATA_ARRAY_PATHS },
        }),
      ),
    },
    'recorded cvc member data',
  );
  const legislators = new URL(CONGRESS_LEGISLATORS_CURRENT_URL);
  logger.info(
    {
      url: legislators.href,
      outcome: describe(await http.getJson(legislators, currentLegislatorsSchema)),
    },
    'recorded congress-legislators',
  );
}

const isDirectRun = process.argv[1]?.endsWith('record-senate-fixtures.ts') === true;
if (isDirectRun) {
  recordFixtures().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
