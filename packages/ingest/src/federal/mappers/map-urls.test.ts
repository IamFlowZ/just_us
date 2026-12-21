/**
 * M2-18 U2 for the federal mappers: every stored URL Congress.gov supplies goes through
 * parseHttpUrl. Each case substitutes `javascript:alert(1)` into a recorded response in the test
 * (never a fabricated file): the field is nulled, the link dropped or the built URL used, one
 * RejectedUrl names the field, and the rest of the record is unchanged. Built URLs (member
 * source_url, GovInfo text_url, the bill page fallback) are never checked.
 */
import type { HttpSuccess } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import type { BillKey } from '../bill-types.js';
import { houseVoteMembersUrl, memberUrl } from '../congress-gov/congress-gov-urls.js';
import {
  type HouseVoteMemberVotes,
  houseVoteMemberVotesSchema,
} from '../congress-gov/schemas/house-votes.js';
import { memberDetailSchema } from '../congress-gov/schemas/members.js';
import { readHydrationBundle, readJsonFixture } from '../testing/federal-fixtures.js';
import { mapHydratedBill } from './bill-detail-mapper.js';
import { mapHouseVote } from './house-vote-mapper.js';
import { mapMember } from './member-mapper.js';

const BAD = 'javascript:alert(1)';
const SCHEME_REJECTION = { reason: 'scheme', scheme: 'javascript', host: null } as const;
const HR361: BillKey = { congress: 119, type: 'hr', number: 361 };
const BILL_CONTEXT = { sessionId: 'session-119', legislatorIds: new Map(), stateCode: 'IN' };

describe('federal bill URLs (M2-18 U2, recorded H.R. 361)', () => {
  it('the unmodified recorded bill has no rejected URL', async () => {
    expect(mapHydratedBill(await readHydrationBundle(HR361), BILL_CONTEXT).rejectedUrls).toEqual(
      [],
    );
  });

  it('a bad legislationUrl falls back to the built congress.gov page', async () => {
    const bundle = await readHydrationBundle(HR361);
    const clean = mapHydratedBill(bundle, BILL_CONTEXT);
    const record = mapHydratedBill(
      {
        ...bundle,
        detail: { ...bundle.detail, value: { ...bundle.detail.value, legislationUrl: BAD } },
      },
      BILL_CONTEXT,
    );
    expect(record.bill.sourceUrl).toBe(
      'https://www.congress.gov/bill/119th-congress/house-bill/361',
    );
    expect(record.rejectedUrls).toEqual([{ field: 'bill.source_url', ...SCHEME_REJECTION }]);
    expect({ ...record.bill, sourceUrl: null, raw: null }).toEqual({
      ...clean.bill,
      sourceUrl: null,
      raw: null,
    });
    expect(record.versions).toEqual(clean.versions);
  });

  it('a bad format URL drops that link only; the GovInfo text_url and the key are unchanged', async () => {
    const bundle = await readHydrationBundle(HR361);
    const clean = mapHydratedBill(bundle, BILL_CONTEXT);
    const [first, ...rest] = bundle.textVersions;
    const [format, ...otherFormats] = first?.formats ?? [];
    if (first === undefined || format === undefined) {
      throw new Error('fixture invariant: H.R. 361 has a text version with a format');
    }
    const record = mapHydratedBill(
      {
        ...bundle,
        textVersions: [{ ...first, formats: [{ ...format, url: BAD }, ...otherFormats] }, ...rest],
      },
      BILL_CONTEXT,
    );
    const [cleanVersion] = clean.versions;
    const [version] = record.versions;
    expect(version?.links).toEqual(cleanVersion?.links.slice(1));
    expect({ ...version, links: [] }).toEqual({ ...cleanVersion, links: [] });
    expect(record.rejectedUrls).toEqual([{ field: 'bill_version.links.url', ...SCHEME_REJECTION }]);
    expect(record.bill).toEqual(clean.bill);
  });
});

describe('federal member URLs (M2-18 U2, recorded Jim Banks)', () => {
  async function detail() {
    return (await readJsonFixture(memberUrl('B001299'), memberDetailSchema)).value.member;
  }

  it('the unmodified recorded member has no rejected URL', async () => {
    expect(mapMember(await detail(), { congress: 119, stateCode: 'IN' }).rejectedUrls).toEqual([]);
  });

  it('a bad depiction imageUrl nulls image_url', async () => {
    const member = await detail();
    const clean = mapMember(member, { congress: 119, stateCode: 'IN' });
    const depiction = member.depiction;
    if (depiction === undefined || depiction === null) {
      throw new Error('fixture invariant: B001299 has a depiction');
    }
    const mapped = mapMember(
      { ...member, depiction: { ...depiction, imageUrl: BAD } },
      { congress: 119, stateCode: 'IN' },
    );
    expect(mapped.legislator.imageUrl).toBeNull();
    expect(mapped.rejectedUrls).toEqual([{ field: 'legislator.image_url', ...SCHEME_REJECTION }]);
    expect({ ...mapped.legislator, imageUrl: null, raw: null }).toEqual({
      ...clean.legislator,
      imageUrl: null,
      raw: null,
    });
  });

  it('a bad officialWebsiteUrl nulls website_url', async () => {
    const member = await detail();
    const mapped = mapMember(
      { ...member, officialWebsiteUrl: 'ftp://banks.senate.gov/' },
      { congress: 119, stateCode: 'IN' },
    );
    expect(mapped.legislator.websiteUrl).toBeNull();
    expect(mapped.rejectedUrls).toEqual([
      {
        field: 'legislator.website_url',
        reason: 'scheme',
        scheme: 'ftp',
        host: 'banks.senate.gov',
      },
    ]);
    // The member source_url is built from a constant and never checked.
    expect(mapped.legislator.sourceUrl).toBe('https://api.congress.gov/v3/member/B001299');
  });
});

describe('federal House vote URL (M2-18 U2, recorded 119-2-100)', () => {
  async function memberVotes(): Promise<HttpSuccess<HouseVoteMemberVotes>> {
    const success = await readJsonFixture(
      houseVoteMembersUrl(119, 2, 100),
      houseVoteMemberVotesSchema,
    );
    return { value: success.value.houseRollCallVoteMemberVotes, meta: success.meta };
  }
  const context = {
    sessionId: 'session-119',
    legislatorIds: new Map<string, string>(),
    stateCode: 'IN',
    requested: { congress: 119, session: 2, rollCallNumber: 100 },
  } as const;

  it('the unmodified recorded vote has no rejected URL', async () => {
    expect(mapHouseVote(await memberVotes(), context).rejectedUrls).toEqual([]);
  });

  it('a bad sourceDataURL nulls votes.source_url', async () => {
    const votes = await memberVotes();
    const clean = mapHouseVote(votes, context);
    const mapped = mapHouseVote(
      { ...votes, value: { ...votes.value, sourceDataURL: BAD } },
      context,
    );
    expect(mapped.vote.sourceUrl).toBeNull();
    expect(mapped.rejectedUrls).toEqual([{ field: 'vote.source_url', ...SCHEME_REJECTION }]);
    expect({ ...mapped.vote, sourceUrl: null, raw: null }).toEqual({
      ...clean.vote,
      sourceUrl: null,
      raw: null,
    });
  });
});
