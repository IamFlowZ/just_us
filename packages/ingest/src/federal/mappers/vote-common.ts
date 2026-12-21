/** Pieces shared by the house-vote and Clerk vote mappers. Pure. */
import type { VoteDocument, VoteOption } from '@just-us/db';
import type { RejectedUrl } from '../../common/rejected-url.js';
import type { BillKey } from '../bill-types.js';
import type { CongressSession } from '../calendar.js';
import type { VoteLinkedBillRow, VotePositionDraft, VoteRow } from './records.js';

/** What one roll call maps to, whichever transport carried it. */
export interface MappedVote {
  readonly vote: VoteRow;
  /** A bill-type document: the loader links the bill, or inserts `partialBill` when it is absent. */
  readonly billReference: { readonly key: BillKey; readonly partialBill: VoteLinkedBillRow } | null;
  /** Tracked-state voters only. */
  readonly positions: readonly VotePositionDraft[];
  readonly unresolvedCount: number;
  readonly via: 'congress-gov' | 'house-clerk';
  /** M2-18 U2. Source URLs refused (the field was nulled). Built URLs are never checked. */
  readonly rejectedUrls: readonly RejectedUrl[];
}

/** Context of the vote mappers. */
export interface VoteMappingContext {
  readonly sessionId: string;
  /** Legislator ids by bioguide id. */
  readonly legislatorIds: ReadonlyMap<string, string>;
  /** Only this state's voters get position rows ('IN'). */
  readonly stateCode: string;
}

/** `result` wordings that mean the question carried; anything else leaves `passed` null. */
export const PASSING_RESULTS = ['Passed', 'Agreed to'] as const;
/** `result` wordings that mean the question failed. */
export const FAILING_RESULTS = ['Failed', 'Not Agreed to'] as const;

const PASSING: ReadonlySet<string> = new Set(PASSING_RESULTS.map((result) => result.toLowerCase()));
const FAILING: ReadonlySet<string> = new Set(FAILING_RESULTS.map((result) => result.toLowerCase()));
const SUPERMAJORITY_PREFIX = /^\s*(\d+\/\d+)\b/;
const QUORUM = /quorum/i;

/** 'Passed'/'Agreed to' → true, 'Failed'/'Not Agreed to' → false, else null (never invented). */
export function passedFromResult(result: string | null | undefined): boolean | null {
  const normalized = result?.trim().toLowerCase() ?? '';
  if (PASSING.has(normalized)) {
    return true;
  }
  return FAILING.has(normalized) ? false : null;
}

/** '2/3 Yea-And-Nay' → '2/3'; '3/5 …' → '3/5'; 'Quorum' → null; any other non-empty type → '1/2'. */
export function majorityRequirementFromVoteType(
  voteType: string | null | undefined,
): string | null {
  const text = voteType?.trim() ?? '';
  if (text === '' || QUORUM.test(text)) {
    return null;
  }
  return SUPERMAJORITY_PREFIX.exec(text)?.[1] ?? '1/2';
}

/** '119-2-123': `votes.source_id` of a House roll call. */
export function houseVoteSourceId(
  congress: number,
  session: CongressSession,
  rollCallNumber: number,
): string {
  return `${congress}-${session}-${rollCallNumber}`;
}

/** The four counts, tallied over every voter by `vote_option`. */
export interface VoteCounts {
  readonly yesCount: number;
  readonly noCount: number;
  readonly presentCount: number;
  readonly notVotingCount: number;
}

/** Tallies options; 'other' (a Speaker candidate) and 'excused' fall in no column. */
export function tallyVoteOptions(options: readonly VoteOption[]): VoteCounts {
  const count = (option: VoteOption): number =>
    options.filter((candidate) => candidate === option).length;
  return {
    yesCount: count('yes'),
    noCount: count('no'),
    presentCount: count('present'),
    notVotingCount: count('not_voting'),
  };
}

/** The primary document and, for an amendment vote, the amendment. */
export function voteDocuments(input: {
  readonly documentType: string | null;
  readonly documentNumber: string | null;
  readonly amendmentType: string | null;
  readonly amendmentNumber: string | null;
}): readonly VoteDocument[] {
  const documents: VoteDocument[] = [];
  if (input.documentType !== null || input.documentNumber !== null) {
    documents.push({ type: input.documentType ?? '', number: input.documentNumber, title: null });
  }
  if (input.amendmentNumber !== null) {
    documents.push({
      type: input.amendmentType ?? 'amendment',
      number: input.amendmentNumber,
      title: null,
    });
  }
  return documents;
}
