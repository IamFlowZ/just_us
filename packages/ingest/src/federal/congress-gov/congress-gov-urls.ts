/**
 * Congress.gov URL builders. Every builder starts from `new URL(path, base)`, sets its parameters in
 * a fixed order and `format=json` last (the API defaults to XML), and never writes an API key: the
 * key travels in the `X-Api-Key` header. Fixture file names hash `url.href`, so the parameter order
 * is part of the contract. Pure.
 */
import { type BillKey, billApiPath } from '../bill-types.js';
import type { CongressSession } from '../calendar.js';

/** The v3 API root. */
export const CONGRESS_GOV_API_BASE_URL = 'https://api.congress.gov/v3/';
/** The documented page-size maximum. */
export const CONGRESS_GOV_PAGE_SIZE = 250;
/** URLSearchParams serialises the space as '+': `sort=updateDate+desc`. */
export const UPDATE_DATE_DESCENDING = 'updateDate desc' as const;
/** The two per-member legislation lists. */
export const MEMBER_LEGISLATION_RELATIONS = ['sponsored', 'cosponsored'] as const;
/** One of {@link MEMBER_LEGISLATION_RELATIONS}. */
export type MemberLegislationRelation = (typeof MEMBER_LEGISLATION_RELATIONS)[number];
/** The bill sub-resources hydration reads. */
export const BILL_SUBRESOURCES = ['cosponsors', 'actions', 'text', 'summaries'] as const;
/** One of {@link BILL_SUBRESOURCES}. */
export type BillSubresource = (typeof BILL_SUBRESOURCES)[number];

/** One page of a list: 0-based offset and page size. */
export interface PageRequest {
  readonly offset: number;
  readonly limit: number;
}

/** The update-date window of the bill feed. */
export interface UpdateWindow {
  readonly from: Date;
  readonly to: Date;
}

const FORMAT_PARAMETER = 'format';
const JSON_FORMAT = 'json';

function apiUrl(path: string, parameters: ReadonlyArray<readonly [string, string]>): URL {
  const url = new URL(path, CONGRESS_GOV_API_BASE_URL);
  for (const [name, value] of parameters) {
    url.searchParams.set(name, value);
  }
  url.searchParams.set(FORMAT_PARAMETER, JSON_FORMAT);
  return url;
}

function pageParameters(page: PageRequest): ReadonlyArray<readonly [string, string]> {
  if (!Number.isSafeInteger(page.offset) || page.offset < 0) {
    throw new RangeError(`Page offset must be a non-negative integer, got ${page.offset}`);
  }
  if (!Number.isSafeInteger(page.limit) || page.limit < 1) {
    throw new RangeError(`Page limit must be a positive integer, got ${page.limit}`);
  }
  return [
    ['offset', String(page.offset)],
    ['limit', String(page.limit)],
  ];
}

/** 'YYYY-MM-DDTHH:MM:SSZ' (milliseconds dropped): the filter format the API documents. */
export function formatApiDateTime(instant: Date): string {
  if (Number.isNaN(instant.getTime())) {
    throw new RangeError('formatApiDateTime: invalid Date');
  }
  return `${instant.toISOString().slice(0, 19)}Z`;
}

/** …/member/congress/119/IN?currentMember=true&offset=0&limit=250&format=json */
export function stateMembersUrl(congress: number, stateCode: string, page: PageRequest): URL {
  return apiUrl(`member/congress/${congress}/${stateCode}`, [
    ['currentMember', 'true'],
    ...pageParameters(page),
  ]);
}

/** …/member/B001299?format=json */
export function memberUrl(bioguideId: string): URL {
  return apiUrl(`member/${bioguideId}`, []);
}

/** …/member/B001299/sponsored-legislation?offset=0&limit=250&format=json */
export function memberLegislationUrl(
  bioguideId: string,
  relation: MemberLegislationRelation,
  page: PageRequest,
): URL {
  return apiUrl(`member/${bioguideId}/${relation}-legislation`, pageParameters(page));
}

/** …/bill/119?fromDateTime=…&toDateTime=…&sort=updateDate+desc&offset=0&limit=250&format=json */
export function updatedBillsUrl(congress: number, window: UpdateWindow, page: PageRequest): URL {
  return apiUrl(`bill/${congress}`, [
    ['fromDateTime', formatApiDateTime(window.from)],
    ['toDateTime', formatApiDateTime(window.to)],
    ['sort', UPDATE_DATE_DESCENDING],
    ...pageParameters(page),
  ]);
}

/** …/bill/119/hr/1234?format=json */
export function billUrl(key: BillKey): URL {
  return apiUrl(billApiPath(key), []);
}

/** …/bill/119/hr/1234/actions?offset=0&limit=250&format=json */
export function billSubresourceUrl(
  key: BillKey,
  subresource: BillSubresource,
  page: PageRequest,
): URL {
  return apiUrl(`${billApiPath(key)}/${subresource}`, pageParameters(page));
}

/** …/house-vote/119/2?offset=0&limit=250&format=json */
export function houseVotesUrl(congress: number, session: CongressSession, page: PageRequest): URL {
  return apiUrl(`house-vote/${congress}/${session}`, pageParameters(page));
}

/** …/house-vote/119/2/100/members?format=json */
export function houseVoteMembersUrl(
  congress: number,
  session: CongressSession,
  rollCallNumber: number,
): URL {
  return apiUrl(`house-vote/${congress}/${session}/${rollCallNumber}/members`, []);
}
