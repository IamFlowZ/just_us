/** House Clerk roll-call XML → the same vote row shape as the house-vote mapper. Pure. */
import { type HttpSuccess, xmlTextContent } from '@just-us/shared';
import { SourceDataError } from '../../common/errors.js';
import { billTypeEntry, parseClerkLegislationNumber } from '../bill-types.js';
import type { CongressSession } from '../calendar.js';
import { easternWallTimeToInstant, isWallTime, parseClerkActionDate } from '../eastern-time.js';
import type { ClerkRollCall } from '../house-clerk/roll-call-schema.js';
import { normalizePartyName } from '../party.js';
import { mapVoteLinkedPartialBill } from './member-legislation-mapper.js';
import type { VotePositionDraft } from './records.js';
import {
  houseVoteSourceId,
  type MappedVote,
  majorityRequirementFromVoteType,
  passedFromResult,
  tallyVoteOptions,
  type VoteMappingContext,
  voteDocuments,
} from './vote-common.js';
import { toVoteOption } from './vote-option.js';

/** '1st' | '2nd' → 1 | 2. */
const SESSION_ORDINALS = { '1st': 1, '2nd': 2 } as const satisfies Readonly<
  Record<string, CongressSession>
>;

function isSessionOrdinal(value: string): value is keyof typeof SESSION_ORDINALS {
  return Object.hasOwn(SESSION_ORDINALS, value);
}

/**
 * The same row as `mapHouseVote`, from Clerk XML: voted_at from `action-date` + `@time-etz`
 * (Eastern), counts from `totals-by-vote` (else tallied), description = `vote-desc`, `legis-num` →
 * bill key, source_updated_at null (so the next house-vote pass sees a change and upgrades the row
 * in place), amendment_number = the Clerk's `amendment-num`.
 */
export function mapClerkRollCall(
  rollCall: HttpSuccess<ClerkRollCall>,
  context: VoteMappingContext & {
    readonly congress: number;
    readonly congressSession: CongressSession;
    readonly rollCallNumber: number;
    readonly sourceUrl: string;
  },
): MappedVote {
  const metadata = rollCall.value['vote-metadata'];
  const recorded = rollCall.value['vote-data']['recorded-vote'];
  const sourceId = houseVoteSourceId(
    context.congress,
    context.congressSession,
    context.rollCallNumber,
  );
  const fail = (problem: string): SourceDataError =>
    new SourceDataError({ source: 'house-clerk', entity: 'roll-call', key: sourceId, problem });
  const session = isSessionOrdinal(metadata.session)
    ? SESSION_ORDINALS[metadata.session]
    : undefined;
  if (
    metadata.congress !== context.congress ||
    session !== context.congressSession ||
    metadata['rollcall-num'] !== context.rollCallNumber
  ) {
    throw fail(
      `document describes ${metadata.congress}-${metadata.session}-${metadata['rollcall-num']}`,
    );
  }
  const votedOn = parseClerkActionDate(metadata['action-date']);
  if (votedOn === undefined) {
    throw fail(`action date "${metadata['action-date']}" is not d-Mon-YYYY`);
  }
  const time = metadata['action-time']?.['@_time-etz'];
  if (time !== undefined && !isWallTime(time)) {
    throw fail(`action time "${time}" is not a clock time`);
  }
  const tracked = recorded.filter((entry) => entry.legislator['@_state'] === context.stateCode);
  const voterKeys = tracked.map((entry) => entry.legislator['@_name-id']);
  if (new Set(voterKeys).size !== voterKeys.length) {
    throw fail('a voter is listed twice');
  }
  const billKey = parseClerkLegislationNumber(metadata['legis-num'] ?? '', context.congress);
  const documentType = billKey === undefined ? null : billTypeEntry(billKey.type).display;
  const documentNumber = billKey === undefined ? null : String(billKey.number);
  const amendmentNumber = metadata['amendment-num'] ?? null;
  const totals = metadata['vote-totals']?.['totals-by-vote'];
  const counts =
    totals === undefined
      ? tallyVoteOptions(recorded.map((entry) => toVoteOption(entry.vote)))
      : {
          yesCount: totals['yea-total'],
          noCount: totals['nay-total'],
          presentCount: totals['present-total'],
          notVotingCount: totals['not-voting-total'],
        };
  const positions = tracked.map(
    (entry): VotePositionDraft => ({
      legislatorId: context.legislatorIds.get(entry.legislator['@_name-id']) ?? null,
      voterKey: entry.legislator['@_name-id'],
      voterName:
        entry.legislator['#text'] ??
        entry.legislator['@_unaccented-name'] ??
        entry.legislator['@_name-id'],
      option: toVoteOption(entry.vote),
      rawOption: entry.vote,
      party: normalizePartyName(entry.legislator['@_party']),
    }),
  );
  const description = xmlTextContent(metadata['vote-desc']).trim();
  const result = metadata['vote-result'] ?? '';
  return {
    via: 'house-clerk',
    vote: {
      level: 'federal',
      chamber: 'house',
      source: 'congress_gov',
      sourceId,
      sessionId: context.sessionId,
      rollCallNumber: context.rollCallNumber,
      congressSession: context.congressSession,
      votedOn,
      votedAt: time === undefined ? null : easternWallTimeToInstant(votedOn, time),
      question: xmlTextContent(metadata['vote-question']).trim(),
      description: description === '' ? null : description,
      result,
      passed: passedFromResult(result),
      majorityRequirement: majorityRequirementFromVoteType(metadata['vote-type']),
      ...counts,
      documentType,
      documentNumber,
      documents: voteDocuments({
        documentType,
        documentNumber,
        amendmentType: null,
        amendmentNumber,
      }),
      amendmentNumber,
      sourceUrl: context.sourceUrl,
      sourceUpdatedAt: null,
      contentSha256: rollCall.meta.bodySha256,
      raw: { via: 'house-clerk', metadata, results: tracked },
    },
    billReference:
      billKey === undefined
        ? null
        : {
            key: billKey,
            partialBill: mapVoteLinkedPartialBill(billKey, { sessionId: context.sessionId }),
          },
    positions,
    unresolvedCount: positions.filter((position) => position.legislatorId === null).length,
    // The Clerk XML URL is built from constants, never taken from the payload.
    rejectedUrls: [],
  };
}
