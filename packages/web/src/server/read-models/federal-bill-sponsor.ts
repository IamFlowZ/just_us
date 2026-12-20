/**
 * The federal sponsor and cosponsor count, read from `bills.raw` (Congress.gov's bill detail). The
 * schemas follow the recorded rows (fixtures/stored-json/bill-raw-sponsors.json, M5): every sponsor
 * has bioguideId, names, party and state; middleName and district are sometimes absent;
 * `cosponsors` is absent on some bills.
 */
import type { Chamber } from '@just-us/db';
import { z } from 'zod';
import type { FederalSponsorView } from './bill-page-view.js';
import { parseStoredJson } from './stored-json.js';

const BILLS_TABLE = 'bills';
export const RAW_SPONSOR_COLUMN = "raw->'sponsors'->0";
export const RAW_COSPONSORS_COLUMN = "raw->'cosponsors'";

/** `raw.sponsors[0]`; unknown keys (url, fullName, isByRequest) are allowed and dropped. */
export const federalSponsorSchema = z.object({
  bioguideId: z.string().min(1),
  firstName: z.string(),
  middleName: z.string().optional(),
  lastName: z.string(),
  party: z.string().min(1),
  state: z.string().min(1),
  district: z.number().int().optional(),
});

/** `raw.cosponsors`: absent (SQL null) or an object with a count. */
export const federalCosponsorsSchema = z
  .object({ count: z.number().int().nonnegative() })
  .nullable();

/** What the bill row tells the sponsor parser besides the raw value. */
export interface FederalSponsorContext {
  readonly billSlug: string;
  /** bills.chamber: a member introduces bills in their own chamber. */
  readonly billChamber: Chamber;
  /** legislators.slug whose (congress_gov, source_id) is the sponsor's bioguide id, else null. */
  readonly legislatorSlug: string | null;
}

/** raw.sponsors[0] → FederalSponsorView. Throws WebStoredDataInvalidError naming the bill. */
export function parseFederalSponsor(
  rawSponsor: unknown,
  context: FederalSponsorContext,
): FederalSponsorView {
  const sponsor = parseStoredJson(federalSponsorSchema, rawSponsor, {
    table: BILLS_TABLE,
    naturalKey: context.billSlug,
    column: RAW_SPONSOR_COLUMN,
  });
  return {
    bioguideId: sponsor.bioguideId,
    firstName: sponsor.firstName,
    middleName: sponsor.middleName ?? null,
    lastName: sponsor.lastName,
    partyCode: sponsor.party,
    stateCode: sponsor.state,
    district: sponsor.district ?? null,
    isHouseMember: context.billChamber === 'house',
    legislatorSlug: context.legislatorSlug,
  };
}

/** raw.cosponsors → its count, 0 when the key is absent (M5). Throws WebStoredDataInvalidError. */
export function parseFederalCosponsorCount(rawCosponsors: unknown, billSlug: string): number {
  const cosponsors = parseStoredJson(federalCosponsorsSchema, rawCosponsors, {
    table: BILLS_TABLE,
    naturalKey: billSlug,
    column: RAW_COSPONSORS_COLUMN,
  });
  return cosponsors?.count ?? 0;
}
