/** `house-vote` member votes → vote row, bill reference and tracked-state positions. Pure. */
import type { HttpSuccess } from '@just-us/shared';
import { SourceDataError } from '../../common/errors.js';
import { checkOptionalUrl } from '../../common/rejected-url.js';
import { billKeyFromParts, billTypeEntry } from '../bill-types.js';
import type { CongressSession } from '../calendar.js';
import type { HouseVoteMemberVotes } from '../congress-gov/schemas/house-votes.js';
import { easternCalendarDate } from '../eastern-time.js';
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

/** The roll call that was requested; the payload must describe it. */
export interface RequestedHouseVote {
  readonly congress: number;
  readonly session: CongressSession;
  readonly rollCallNumber: number;
}

/**
 * vote: level federal, chamber house, source congress_gov (for both transports: one row per roll
 * call), source_id '119-2-123', voted_on = the Eastern date of `startDate`, voted_at = `startDate`,
 * question = `voteQuestion`, result as worded ('' when absent), `passed` from the wording, majority
 * from `voteType`, counts tallied over ALL results, documents and amendment, source_url = the Clerk
 * XML, source_updated_at = `updateDate`, content_sha256 = the body hash, raw = the vote with
 * tracked-state results only. Positions: tracked state only, keyed by `bioguideID`.
 */
export function mapHouseVote(
  memberVotes: HttpSuccess<HouseVoteMemberVotes>,
  context: VoteMappingContext & { readonly requested: RequestedHouseVote },
): MappedVote {
  const { results, ...fields } = memberVotes.value;
  const { requested } = context;
  const sourceId = houseVoteSourceId(
    requested.congress,
    requested.session,
    requested.rollCallNumber,
  );
  if (
    fields.congress !== requested.congress ||
    fields.sessionNumber !== requested.session ||
    fields.rollCallNumber !== requested.rollCallNumber
  ) {
    throw new SourceDataError({
      source: 'congress.gov',
      entity: 'house-vote',
      key: sourceId,
      problem: `payload describes ${fields.congress}-${fields.sessionNumber}-${fields.rollCallNumber}`,
    });
  }
  const trackedResults = results.filter((result) => result.voteState === context.stateCode);
  const sourceUrl = checkOptionalUrl('vote.source_url', fields.sourceDataURL);
  const voterKeys = trackedResults.map((result) => result.bioguideID);
  if (new Set(voterKeys).size !== voterKeys.length) {
    throw new SourceDataError({
      source: 'congress.gov',
      entity: 'house-vote',
      key: sourceId,
      problem: 'a voter is listed twice',
    });
  }
  const billKey =
    fields.legislationType === null ||
    fields.legislationType === undefined ||
    fields.legislationNumber === null ||
    fields.legislationNumber === undefined
      ? undefined
      : billKeyFromParts(requested.congress, fields.legislationType, fields.legislationNumber);
  const documentType =
    billKey === undefined ? (fields.legislationType ?? null) : billTypeEntry(billKey.type).display;
  const documentNumber = fields.legislationNumber ?? null;
  const amendmentNumber = fields.amendmentNumber ?? null;
  const positions = trackedResults.map(
    (result): VotePositionDraft => ({
      legislatorId: context.legislatorIds.get(result.bioguideID) ?? null,
      voterKey: result.bioguideID,
      voterName: [result.firstName, result.lastName]
        .filter((part) => part !== null && part !== undefined && part !== '')
        .join(' '),
      option: toVoteOption(result.voteCast),
      rawOption: result.voteCast,
      party: normalizePartyName(result.voteParty),
    }),
  );
  const startDate = new Date(fields.startDate);
  return {
    via: 'congress-gov',
    vote: {
      level: 'federal',
      chamber: 'house',
      source: 'congress_gov',
      sourceId,
      sessionId: context.sessionId,
      rollCallNumber: requested.rollCallNumber,
      congressSession: requested.session,
      votedOn: easternCalendarDate(startDate),
      votedAt: startDate,
      question: fields.voteQuestion,
      description: null,
      result: fields.result ?? '',
      passed: passedFromResult(fields.result),
      majorityRequirement: majorityRequirementFromVoteType(fields.voteType),
      ...tallyVoteOptions(results.map((result) => toVoteOption(result.voteCast))),
      documentType,
      documentNumber,
      documents: voteDocuments({
        documentType,
        documentNumber,
        amendmentType: fields.amendmentType ?? null,
        amendmentNumber,
      }),
      amendmentNumber,
      sourceUrl: sourceUrl.url,
      sourceUpdatedAt: new Date(fields.updateDate),
      contentSha256: memberVotes.meta.bodySha256,
      raw: { via: 'congress-gov', ...fields, results: trackedResults },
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
    rejectedUrls: sourceUrl.rejected,
  };
}
