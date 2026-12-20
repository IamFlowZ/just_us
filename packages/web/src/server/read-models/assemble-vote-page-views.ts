/**
 * Pure: the vote query rows → frozen VotePageView[], in V1's order. Parses documents and the Senate
 * tie-break, converts instants to ISO. Positions are passed through as stored: the read model neither
 * pads federal positions to the chamber-wide counts nor checks them against the counts.
 */
import { deepFreeze } from './deep-freeze.js';
import { assertChildrenBelongToRoots, groupRowsBy } from './group-rows.js';
import type { VotePageRows, VotePositionRow, VoteRootRow } from './query-vote-page-rows.js';
import type { BillReference } from './route-keys.js';
import { parseSenateTieBreaker } from './senate-tie-breaker.js';
import { toNullableIsoInstant } from './view-primitives.js';
import { parseVoteDocuments } from './vote-documents.js';
import type { VotePageView, VotePositionView } from './vote-page-view.js';

function toBillReference(row: VoteRootRow): BillReference | null {
  if (
    row.billSlug === null ||
    row.billLevel === null ||
    row.billSessionIdentifier === null ||
    row.billType === null ||
    row.billNumber === null ||
    row.billIdentifier === null ||
    row.billTitle === null
  ) {
    return null;
  }
  return {
    routeKey: {
      level: row.billLevel,
      sessionIdentifier: row.billSessionIdentifier,
      billType: row.billType,
      number: row.billNumber,
    },
    slug: row.billSlug,
    identifier: row.billIdentifier,
    title: row.billTitle,
  };
}

function toPositionView(row: VotePositionRow): VotePositionView {
  const legislator =
    row.legislatorSlug === null || row.legislatorDisplayName === null
      ? null
      : {
          slug: row.legislatorSlug,
          displayName: row.legislatorDisplayName,
          givenName: row.legislatorGivenName,
          familyName: row.legislatorFamilyName,
          party: row.legislatorParty,
        };
  return {
    voterKey: row.voterKey,
    voterName: row.voterName,
    option: row.option,
    rawOption: row.rawOption,
    positionParty: row.positionParty,
    legislator,
    seatAtVote: row.hasSeatAtVote
      ? { districtNumber: row.seatDistrictNumber, termParty: row.seatTermParty }
      : null,
    seatedInOtherChamberAtVote: row.seatedInOtherChamber,
  };
}

function toVotePageView(root: VoteRootRow, positions: readonly VotePositionRow[]): VotePageView {
  const naturalKey = `${root.source} ${root.sourceId}`;
  return {
    routeKey: {
      level: root.level,
      chamber: root.chamber,
      sessionIdentifier: root.sessionIdentifier,
      congressSession: root.congressSession,
      rollCallNumber: root.rollCallNumber,
      sourceId: root.sourceId,
    },
    source: root.source,
    sessionName: root.sessionName,
    votedOn: root.votedOn,
    votedAt: toNullableIsoInstant(root.votedAt),
    question: root.question,
    motionKind: root.motionKind,
    description: root.description,
    result: root.result,
    passed: root.passed,
    majorityRequirement: root.majorityRequirement,
    counts: {
      yes: root.yesCount,
      no: root.noCount,
      present: root.presentCount,
      notVoting: root.notVotingCount,
    },
    tieBreaker: parseSenateTieBreaker(root.source, root.rawTieBreaker, naturalKey),
    bill: toBillReference(root),
    amendmentNumber: root.amendmentNumber,
    documents: parseVoteDocuments(root.documents, naturalKey),
    sourceUrl: root.sourceUrl,
    positions: positions.map(toPositionView),
  };
}

/** VotePageRows → views, one per V1 row, in V1 order. Throws WebStoredDataInvalidError on drift. */
export function assembleVotePageViews(rows: VotePageRows): readonly VotePageView[] {
  const rootIds = new Set(rows.votes.map((root) => root.id));
  const positionsByVote = groupRowsBy(rows.positions, (row) => row.voteId);
  assertChildrenBelongToRoots(positionsByVote, rootIds, 'vote position');
  return deepFreeze(
    rows.votes.map((root) => toVotePageView(root, positionsByVote.get(root.id) ?? [])),
  );
}
