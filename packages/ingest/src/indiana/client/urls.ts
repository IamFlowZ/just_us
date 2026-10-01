/**
 * Pure URL builders for the Open States v3 endpoints (design §3.3). `include`, `id` and
 * `identifier` are repeated parameters: FastAPI declares them as lists, and a comma-joined value
 * fails enum validation (422). Parameter order is fixed (jurisdiction, session, filter, sort,
 * include…, per_page, page), so recorded fixture names, which hash the URL, stay stable.
 */
import {
  INDIANA_JURISDICTION_ID,
  OPENSTATES_API_ORIGIN,
  OPENSTATES_BILL_INCLUDES,
  OPENSTATES_BILL_SORT,
  OPENSTATES_JURISDICTION_INCLUDES,
  OPENSTATES_MAX_IDENTIFIERS_PER_REQUEST,
  OPENSTATES_MAX_PERSON_IDS_PER_REQUEST,
  OPENSTATES_PAGE_SIZE,
  OPENSTATES_PERSON_INCLUDES,
} from '../constants.js';

/** Which bills to list. Every kind is scoped to one session and requests every include. */
export type OpenStatesBillsQuery =
  | { readonly kind: 'session'; readonly session: string }
  /** Sent as `YYYY-MM-DDTHH:MM:SS+00:00` (seconds precision, explicit offset). */
  | { readonly kind: 'updated-since'; readonly session: string; readonly updatedSince: Date }
  /** `YYYY-MM-DD`; upstream compares it as a string with `latest_action_date`. */
  | { readonly kind: 'action-since'; readonly session: string; readonly actionSince: string }
  /** 1–20 identifiers, e.g. 'HB 1065'. */
  | {
      readonly kind: 'identifiers';
      readonly session: string;
      readonly identifiers: readonly string[];
    };

/** Which people to list. */
export type OpenStatesPeopleQuery =
  /** `jurisdiction=…`: current members only. */
  | { readonly kind: 'current' }
  /** 1–50 `ocd-person` ids, any status (former members included). */
  | { readonly kind: 'ids'; readonly ids: readonly string[] };

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SECONDS_PRECISION_LENGTH = 'YYYY-MM-DDTHH:MM:SS'.length;
const UTC_OFFSET_SUFFIX = '+00:00';

function assertPageNumber(page: number): void {
  if (!Number.isInteger(page) || page < 1) {
    throw new RangeError(`Open States page numbers start at 1, got ${page}`);
  }
}

function appendAll(url: URL, name: string, values: readonly string[]): void {
  for (const value of values) {
    url.searchParams.append(name, value);
  }
}

/** `2026-09-25T00:00:00+00:00`: Python's `fromisoformat` accepts it on every supported version. */
export function formatUpdatedSince(instant: Date): string {
  if (Number.isNaN(instant.getTime())) {
    throw new RangeError('formatUpdatedSince: invalid Date');
  }
  return `${instant.toISOString().slice(0, SECONDS_PRECISION_LENGTH)}${UTC_OFFSET_SUFFIX}`;
}

/** `…/jurisdictions/ocd-jurisdiction/country:us/state:in/government?include=legislative_sessions`. */
export function buildJurisdictionUrl(): URL {
  const url = new URL(`/jurisdictions/${INDIANA_JURISDICTION_ID}`, OPENSTATES_API_ORIGIN);
  appendAll(url, 'include', OPENSTATES_JURISDICTION_INCLUDES);
  return url;
}

/** `…/bills?jurisdiction=…&session=…&<filter>&sort=updated_desc&include=…&per_page=20&page=N`. */
export function buildBillsUrl(query: OpenStatesBillsQuery, page: number): URL {
  assertPageNumber(page);
  const url = new URL('/bills', OPENSTATES_API_ORIGIN);
  url.searchParams.append('jurisdiction', INDIANA_JURISDICTION_ID);
  url.searchParams.append('session', query.session);
  switch (query.kind) {
    case 'session':
      break;
    case 'updated-since':
      url.searchParams.append('updated_since', formatUpdatedSince(query.updatedSince));
      break;
    case 'action-since':
      if (!ISO_DATE_PATTERN.test(query.actionSince)) {
        throw new RangeError(`action_since must be YYYY-MM-DD, got ${query.actionSince}`);
      }
      url.searchParams.append('action_since', query.actionSince);
      break;
    case 'identifiers':
      if (
        query.identifiers.length === 0 ||
        query.identifiers.length > OPENSTATES_MAX_IDENTIFIERS_PER_REQUEST
      ) {
        throw new RangeError(
          `identifier= takes 1–${OPENSTATES_MAX_IDENTIFIERS_PER_REQUEST} values per request, got ${query.identifiers.length}`,
        );
      }
      appendAll(url, 'identifier', query.identifiers);
      break;
  }
  url.searchParams.append('sort', OPENSTATES_BILL_SORT);
  appendAll(url, 'include', OPENSTATES_BILL_INCLUDES);
  url.searchParams.append('per_page', String(OPENSTATES_PAGE_SIZE.bills));
  url.searchParams.append('page', String(page));
  return url;
}

/** `…/people?jurisdiction=…` (current) or `…/people?id=…&id=…` (any status), then includes and paging. */
export function buildPeopleUrl(query: OpenStatesPeopleQuery, page: number): URL {
  assertPageNumber(page);
  const url = new URL('/people', OPENSTATES_API_ORIGIN);
  switch (query.kind) {
    case 'current':
      url.searchParams.append('jurisdiction', INDIANA_JURISDICTION_ID);
      break;
    case 'ids':
      if (query.ids.length === 0 || query.ids.length > OPENSTATES_MAX_PERSON_IDS_PER_REQUEST) {
        throw new RangeError(
          `id= takes 1–${OPENSTATES_MAX_PERSON_IDS_PER_REQUEST} values per request, got ${query.ids.length}`,
        );
      }
      appendAll(url, 'id', query.ids);
      break;
  }
  appendAll(url, 'include', OPENSTATES_PERSON_INCLUDES);
  url.searchParams.append('per_page', String(OPENSTATES_PAGE_SIZE.people));
  url.searchParams.append('page', String(page));
  return url;
}
