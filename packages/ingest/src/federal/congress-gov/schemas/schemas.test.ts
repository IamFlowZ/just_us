import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createHttpClient,
  HttpSchemaMismatchError,
  parseXml,
  recordedExchangeSchema,
} from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import {
  clerkRollCallSchema,
  HOUSE_CLERK_ROLL_CALL_ARRAY_PATHS,
} from '../../house-clerk/roll-call-schema.js';
import {
  CONGRESS_GOV_FIXTURES_DIRECTORY,
  FROZEN_CLOCK,
  HOUSE_CLERK_FIXTURES_DIRECTORY,
  readFixtureJson,
} from '../../testing/federal-fixtures.js';
import { houseVoteMembersUrl, memberUrl } from '../congress-gov-urls.js';
import {
  billActionsPageSchema,
  billCosponsorsPageSchema,
  billDetailSchema,
  billListPageSchema,
  billSummariesPageSchema,
  billTextVersionsPageSchema,
} from './bills.js';
import { houseVoteListPageSchema, houseVoteMemberVotesSchema } from './house-votes.js';
import {
  cosponsoredLegislationPageSchema,
  sponsoredLegislationPageSchema,
} from './member-legislation.js';
import { memberDetailSchema, memberListPageSchema } from './members.js';

/** Which schema parses which recorded path (every Congress.gov fixture must match exactly one). */
const SCHEMAS_BY_PATH: ReadonlyArray<readonly [RegExp, ZodType<unknown>]> = [
  [/^\/v3\/member\/congress\/\d+\/[A-Z]{2}$/, memberListPageSchema],
  [/^\/v3\/member\/[A-Z]\d{6}$/, memberDetailSchema],
  [/^\/v3\/member\/[A-Z]\d{6}\/sponsored-legislation$/, sponsoredLegislationPageSchema],
  [/^\/v3\/member\/[A-Z]\d{6}\/cosponsored-legislation$/, cosponsoredLegislationPageSchema],
  [/^\/v3\/bill\/\d+$/, billListPageSchema],
  [/^\/v3\/bill\/\d+\/[a-z]+\/\d+$/, billDetailSchema],
  [/^\/v3\/bill\/\d+\/[a-z]+\/\d+\/cosponsors$/, billCosponsorsPageSchema],
  [/^\/v3\/bill\/\d+\/[a-z]+\/\d+\/actions$/, billActionsPageSchema],
  [/^\/v3\/bill\/\d+\/[a-z]+\/\d+\/text$/, billTextVersionsPageSchema],
  [/^\/v3\/bill\/\d+\/[a-z]+\/\d+\/summaries$/, billSummariesPageSchema],
  [/^\/v3\/house-vote\/\d+\/[12]$/, houseVoteListPageSchema],
  [/^\/v3\/house-vote\/\d+\/[12]\/\d+\/members$/, houseVoteMemberVotesSchema],
];

async function readExchanges(directory: string) {
  const names = (await readdir(directory)).filter((name) => name.endsWith('.json')).toSorted();
  return Promise.all(
    names.map(async (name) => ({
      name,
      exchange: recordedExchangeSchema.parse(
        JSON.parse(await readFile(join(directory, name), 'utf8')),
      ),
    })),
  );
}

describe('recorded Congress.gov fixtures', () => {
  it('every fixture parses with exactly one schema', async () => {
    const exchanges = await readExchanges(CONGRESS_GOV_FIXTURES_DIRECTORY);
    expect(exchanges.length).toBeGreaterThan(90);
    for (const { name, exchange } of exchanges) {
      const url = new URL(exchange.request.url);
      expect(url.searchParams.get('format'), name).toBe('json');
      expect(
        [...url.searchParams.keys()].some((key) => key.toLowerCase().includes('key')),
        name,
      ).toBe(false);
      const matching = SCHEMAS_BY_PATH.filter(([pattern]) => pattern.test(url.pathname));
      expect(matching, `${name} (${url.pathname})`).toHaveLength(1);
      const [, schema] = matching[0] ?? [];
      const result = schema?.safeParse(JSON.parse(exchange.response.body));
      expect(result?.success, `${name}: ${JSON.stringify(result?.error?.issues.slice(0, 3))}`).toBe(
        true,
      );
    }
  });

  it('never records a request header or the key', async () => {
    for (const { name, exchange } of await readExchanges(CONGRESS_GOV_FIXTURES_DIRECTORY)) {
      expect(Object.keys(exchange.request), name).toEqual(['method', 'url']);
      expect(exchange.response.body.includes('api_key'), name).toBe(false);
    }
  });
});

describe('recorded House Clerk fixtures', () => {
  it('every roll call parses; the missing roll is a 404', async () => {
    const exchanges = await readExchanges(HOUSE_CLERK_FIXTURES_DIRECTORY);
    expect(exchanges.map(({ exchange }) => exchange.response.status).toSorted()).toEqual([
      200, 200, 200, 200, 200, 200, 200, 404,
    ]);
    for (const { name, exchange } of exchanges.filter(
      ({ exchange }) => exchange.response.status === 200,
    )) {
      const xml = parseXml(exchange.response.body, {
        arrayPaths: HOUSE_CLERK_ROLL_CALL_ARRAY_PATHS,
      });
      expect(xml.ok, name).toBe(true);
      const result = clerkRollCallSchema.safeParse(xml.ok ? xml.value : undefined);
      expect(result.success, `${name}: ${JSON.stringify(result.error?.issues.slice(0, 3))}`).toBe(
        true,
      );
    }
  });
});

describe('schema strictness (in-memory mutations of recorded bodies)', () => {
  const votesUrl = houseVoteMembersUrl(119, 2, 300);

  async function memberVotesBody(): Promise<{
    houseRollCallVoteMemberVotes: {
      results: Array<Record<string, unknown>>;
      rollCallNumber: unknown;
    };
  }> {
    return (await readFixtureJson(votesUrl)) as {
      houseRollCallVoteMemberVotes: {
        results: Array<Record<string, unknown>>;
        rollCallNumber: unknown;
      };
    };
  }

  it('accepts the markdown spelling bioguideId and normalises it to bioguideID', async () => {
    const body = await memberVotesBody();
    const [first, ...rest] = body.houseRollCallVoteMemberVotes.results;
    const { bioguideID, ...withoutId } = first ?? {};
    body.houseRollCallVoteMemberVotes.results = [{ ...withoutId, bioguideId: bioguideID }, ...rest];
    const parsed = houseVoteMemberVotesSchema.parse(body);
    expect(parsed.houseRollCallVoteMemberVotes.results[0]?.bioguideID).toBe(bioguideID);
  });

  it('rejects a result without any bioguide id, and a roll number sent as a string', async () => {
    const withoutId = await memberVotesBody();
    const [first, ...rest] = withoutId.houseRollCallVoteMemberVotes.results;
    const { bioguideID: _dropped, ...stripped } = first ?? {};
    withoutId.houseRollCallVoteMemberVotes.results = [stripped, ...rest];
    expect(houseVoteMemberVotesSchema.safeParse(withoutId).success).toBe(false);

    const stringNumber = await memberVotesBody();
    stringNumber.houseRollCallVoteMemberVotes.rollCallNumber = '300';
    expect(houseVoteMemberVotesSchema.safeParse(stringNumber).success).toBe(false);
  });

  it('surfaces a mismatch through the HTTP client as HttpSchemaMismatchError naming the path', async () => {
    const body = (await readFixtureJson(memberUrl('B001299'))) as {
      member: Record<string, unknown>;
    };
    body.member['currentMember'] = 'yes';
    const http = createHttpClient({
      clock: FROZEN_CLOCK,
      fetch: async () =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const failure = await http
      .getJson(memberUrl('B001299'), memberDetailSchema)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(HttpSchemaMismatchError);
    expect(String((failure as Error).message)).toContain('member.currentMember');
  });
});
