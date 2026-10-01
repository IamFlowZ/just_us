import {
  type HttpClient,
  type HttpMiss,
  HttpMissError,
  type HttpResponseMeta,
  type HttpResult,
} from '@just-us/shared';
import {
  CVC_MEMBER_DATA_ARRAY_PATHS,
  type CvcMemberDataDocument,
  cvcMemberDataDocumentSchema,
} from './cvc-member-data-schema.js';
import {
  ROLL_CALL_VOTE_ARRAY_PATHS,
  type RollCallVoteDocument,
  rollCallVoteDocumentSchema,
} from './roll-call-vote-schema.js';
import { cvcMemberDataUrl, rollCallVoteUrl, voteMenuUrl } from './senate-gov-urls.js';
import type { CongressSession } from './support/calendar.js';
import {
  VOTE_MENU_ARRAY_PATHS,
  type VoteMenuDocument,
  voteMenuDocumentSchema,
} from './vote-menu-schema.js';

/** A document that was served and validated. */
export interface SenateXmlFetched<T> {
  readonly kind: 'fetched';
  readonly document: T;
  readonly meta: HttpResponseMeta;
}

/** senate.gov answers a missing file with a 301/302 to an HTML page (never 404). */
export interface SenateXmlNotFound {
  readonly kind: 'not-found';
  /** 'redirect' for senate.gov's 301/302; 'status' for a 404/410. */
  readonly reason: 'status' | 'redirect';
  /** The redirect target, e.g. '…/roll-call-vote-not-available.htm'; null for a 404/410. */
  readonly location: string | null;
  readonly meta: HttpResponseMeta;
}

/** A conditional request whose file has not changed (304). */
export interface SenateXmlNotModified {
  readonly kind: 'not-modified';
  readonly meta: HttpResponseMeta;
}

/** The shared client's error for a not-found outcome, for call sites where the file must exist. */
export function notFoundError(outcome: SenateXmlNotFound): HttpMissError {
  return new HttpMissError({
    kind: 'not-found',
    reason: outcome.reason,
    location: outcome.location,
    meta: outcome.meta,
  });
}

/** Outcome of an unconditional request. */
export type SenateXmlOutcome<T> = SenateXmlFetched<T> | SenateXmlNotFound;
/** Outcome of a conditional request (only the menu is conditional). */
export type SenateXmlConditionalOutcome<T> = SenateXmlOutcome<T> | SenateXmlNotModified;

/** The three senate.gov documents this card reads. */
export interface SenateGovClient {
  /**
   * The session's vote menu. With `ifModifiedSince`, a 304 → 'not-modified'. A menu that does not
   * exist yet (a session before its first vote) is a 302 to file_not_found.htm → 'not-found'.
   */
  readonly getVoteMenu: (
    congress: number,
    session: CongressSession,
    ifModifiedSince: Date | null,
  ) => Promise<SenateXmlConditionalOutcome<VoteMenuDocument>>;
  /**
   * One roll-call detail. Never conditional: a detail's Last-Modified is not a change signal
   * (senate.gov bulk-regenerates them). A vote not published yet is a 301 → 'not-found'.
   */
  readonly getRollCallVote: (
    congress: number,
    session: CongressSession,
    voteNumber: number,
  ) => Promise<SenateXmlOutcome<RollCallVoteDocument>>;
  /** `cvc_member_data.xml`, fetched unconditionally (it is regenerated daily). */
  readonly getCvcMemberData: () => Promise<SenateXmlOutcome<CvcMemberDataDocument>>;
}

function toUnconditionalOutcome<T>(result: HttpResult<T>): SenateXmlOutcome<T> {
  if (result.ok) {
    return { kind: 'fetched', document: result.value.value, meta: result.value.meta };
  }
  const miss: HttpMiss = result.error;
  if (miss.kind === 'not-found') {
    return { kind: 'not-found', reason: miss.reason, location: miss.location, meta: miss.meta };
  }
  // 'unexpected-content' (a 200 HTML page such as an outage page, or malformed XML) is never
  // parsed or guessed at. 'not-modified' is impossible without a conditional header.
  throw new HttpMissError(miss);
}

function toConditionalOutcome<T>(result: HttpResult<T>): SenateXmlConditionalOutcome<T> {
  if (!result.ok && result.error.kind === 'not-modified') {
    return { kind: 'not-modified', meta: result.error.meta };
  }
  return toUnconditionalOutcome(result);
}

/**
 * A thin adapter over `http.getXml(url, schema, { ifModifiedSince, xml: { arrayPaths } })`. Misses
 * map to the outcome unions. 'unexpected-content' (a 200 HTML page, e.g. an outage page) is thrown
 * as the shared HttpMissError: never parsed. Schema mismatches surface as HttpSchemaMismatchError
 * from getXml. Redirects are never followed (the client uses `redirect: 'manual'`).
 */
export function createSenateGovClient(http: HttpClient): SenateGovClient {
  return Object.freeze({
    getVoteMenu: async (
      congress: number,
      session: CongressSession,
      ifModifiedSince: Date | null,
    ): Promise<SenateXmlConditionalOutcome<VoteMenuDocument>> =>
      toConditionalOutcome(
        await http.getXml(voteMenuUrl(congress, session), voteMenuDocumentSchema, {
          ifModifiedSince: ifModifiedSince ?? undefined,
          xml: { arrayPaths: VOTE_MENU_ARRAY_PATHS },
        }),
      ),
    getRollCallVote: async (
      congress: number,
      session: CongressSession,
      voteNumber: number,
    ): Promise<SenateXmlOutcome<RollCallVoteDocument>> =>
      toUnconditionalOutcome(
        await http.getXml(
          rollCallVoteUrl(congress, session, voteNumber),
          rollCallVoteDocumentSchema,
          { xml: { arrayPaths: ROLL_CALL_VOTE_ARRAY_PATHS } },
        ),
      ),
    getCvcMemberData: async (): Promise<SenateXmlOutcome<CvcMemberDataDocument>> =>
      toUnconditionalOutcome(
        await http.getXml(cvcMemberDataUrl(), cvcMemberDataDocumentSchema, {
          xml: { arrayPaths: CVC_MEMBER_DATA_ARRAY_PATHS },
        }),
      ),
  });
}
