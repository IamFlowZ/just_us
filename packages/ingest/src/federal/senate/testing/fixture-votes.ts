/**
 * Test support: the recorded senate.gov documents, parsed exactly as the client parses them.
 */
import {
  CVC_MEMBER_DATA_ARRAY_PATHS,
  type CvcMemberDataDocument,
  cvcMemberDataDocumentSchema,
} from '../cvc-member-data-schema.js';
import { mapRollCallVote, type SenateVoteRecord } from '../map-roll-call-vote.js';
import {
  ROLL_CALL_VOTE_ARRAY_PATHS,
  type RollCallVoteDocument,
  rollCallVoteDocumentSchema,
} from '../roll-call-vote-schema.js';
import { cvcMemberDataUrl, rollCallVoteUrl, voteMenuUrl } from '../senate-gov-urls.js';
import type { CongressSession } from '../support/calendar.js';
import {
  VOTE_MENU_ARRAY_PATHS,
  type VoteMenuDocument,
  voteMenuDocumentSchema,
} from '../vote-menu-schema.js';
import { parseFixtureXml, readFixtureBody, readFixtureXml } from './fixture-documents.js';

/** Vote numbers of the recorded 119-2 details (and of the trimmed 119-2 menu). */
export const RECORDED_119_2_VOTE_NUMBERS = [9, 50, 73, 225, 228, 241, 242, 244] as const;

/** The recorded menu of a session. */
export function fixtureMenu(congress: number, session: CongressSession): VoteMenuDocument {
  return readFixtureXml(
    voteMenuUrl(congress, session),
    voteMenuDocumentSchema,
    VOTE_MENU_ARRAY_PATHS,
  );
}

/** The recorded menu body, for tests that edit the XML text. */
export function fixtureMenuXml(congress: number, session: CongressSession): string {
  return readFixtureBody(voteMenuUrl(congress, session));
}

/** Parses edited menu XML with the production schema. */
export function parseMenuXml(text: string): VoteMenuDocument {
  return parseFixtureXml(text, voteMenuDocumentSchema, VOTE_MENU_ARRAY_PATHS);
}

/** The recorded detail of a roll call. */
export function fixtureRollCall(
  congress: number,
  session: CongressSession,
  voteNumber: number,
): RollCallVoteDocument {
  return readFixtureXml(
    rollCallVoteUrl(congress, session, voteNumber),
    rollCallVoteDocumentSchema,
    ROLL_CALL_VOTE_ARRAY_PATHS,
  );
}

/** The recorded (trimmed) cvc member file. */
export function fixtureCvcMemberData(): CvcMemberDataDocument {
  return readFixtureXml(
    cvcMemberDataUrl(),
    cvcMemberDataDocumentSchema,
    CVC_MEMBER_DATA_ARRAY_PATHS,
  );
}

/** Maps a recorded detail the way the step does (Indiana positions, the given lis map). */
export function fixtureRecord(
  congress: number,
  session: CongressSession,
  voteNumber: number,
  legislatorIdByLisId: ReadonlyMap<string, string>,
): SenateVoteRecord {
  return mapRollCallVote(fixtureRollCall(congress, session, voteNumber), {
    congress,
    session,
    voteNumber,
    sourceUrl: rollCallVoteUrl(congress, session, voteNumber).href,
    legislatorIdByLisId,
    trackedStateCode: 'IN',
  });
}
