import type { VoteDocument, VoteOption } from '@just-us/db';
import { parseTallyCount } from './map-vote-menu.js';
import { parseVoteNumber } from './menu-dates.js';
import type { RollCallVoteDocument } from './roll-call-vote-schema.js';
import {
  billKeyFromAmendmentTarget,
  billKeyFromSenateDocument,
  findBillTypeBySenateDocumentType,
} from './senate-bill-reference.js';
import { senateVoteSourceId } from './senate-gov-urls.js';
import { collapseWhitespace, flattenSenateQuestion } from './senate-question.js';
import { parseSenateTimestamp, type SenateTimestamp } from './senate-timestamp.js';
import { type SenateXmlInvariant, senateInvariantError } from './senate-xml-invariants.js';
import { type BillKey, billDisplayIdentifier, billSourceId } from './support/bill-types.js';
import type { CongressSession } from './support/calendar.js';
import { contentSha256 } from './support/content-hash.js';
import type { MotionKind } from './support/motion-kind.js';
import { normalizePartyName } from './support/party.js';
import { toVoteOption } from './support/vote-option.js';
import { classifySenateMotionKind, classifySenateVoteOutcome } from './vote-classification.js';

/** The `votes` row, without what only the loader knows (session id, bill id). */
export interface SenateVoteRow {
  readonly level: 'federal';
  readonly chamber: 'senate';
  readonly source: 'senate_gov';
  /** '119-2-00244' */
  readonly sourceId: string;
  readonly rollCallNumber: number;
  readonly congressSession: CongressSession;
  /** Eastern calendar date as printed, 'YYYY-MM-DD'. */
  readonly votedOn: string;
  readonly votedAt: Date;
  /** The short question, mixed content flattened ('On the Amendment S.Amdt. 6776'). */
  readonly question: string;
  readonly motionKind: MotionKind;
  readonly description: string | null;
  /** senate.gov publishes no classification. */
  readonly motionClassification: readonly string[];
  readonly result: string;
  readonly passed: boolean | null;
  readonly majorityRequirement: string | null;
  readonly yesCount: number;
  readonly noCount: number;
  readonly presentCount: number;
  readonly notVotingCount: number;
  readonly documentType: string | null;
  readonly documentNumber: string | null;
  /** Every `<document>` in file order (74 on an en bloc vote). */
  readonly documents: readonly VoteDocument[];
  readonly amendmentNumber: string | null;
  readonly sourceUrl: string;
  /** modify_date; null when the record has none (1989-era). */
  readonly sourceUpdatedAt: Date | null;
  readonly contentSha256: string;
  /** The validated document, kept whole. */
  readonly raw: RollCallVoteDocument;
}

/** One `vote_positions` row, without the vote id. */
export interface SenateVotePositionRow {
  readonly legislatorId: string | null;
  /** lis_member_id: 'S391'. */
  readonly voterKey: string;
  /** member_full, the Senate's own label: 'Young (R-IN)'. */
  readonly voterName: string;
  readonly option: VoteOption;
  readonly rawOption: string;
  readonly party: string | null;
}

/** How the bill a vote is about was found. */
export const SENATE_BILL_LINK_SOURCES = ['document', 'amendment-target'] as const;

/** The bill a vote links to; the loader creates a partial row when it is absent. */
export interface SenateBillLink {
  readonly key: BillKey;
  readonly via: (typeof SENATE_BILL_LINK_SOURCES)[number];
  /** Partial-bill title, used only if the bill does not exist yet. */
  readonly title: string;
  readonly officialTitle: string | null;
}

/** Another bill-type document of the vote (en bloc): it gets a partial bills row but not bill_id. */
export interface SenateBillReference {
  readonly key: BillKey;
  readonly title: string;
  readonly officialTitle: string | null;
}

/** A tracked-state voter with no 'lis' identifier match: a defect QA reports. */
export interface UnresolvedVoter {
  readonly lisMemberId: string;
  readonly memberFull: string;
}

/** How the roll call's voters resolved to legislators. */
export interface PositionResolution {
  /** Tracked-state voters linked to a legislator. */
  readonly resolved: number;
  /** Voters from states we do not track: not stored (positions are Indiana-only), expected. */
  readonly untracked: number;
  /** Tracked-state voters with no 'lis' identifier match: stored with legislator_id null. */
  readonly unresolved: readonly UnresolvedVoter[];
}

/** The Vice President's tie-breaking vote (not a member position; kept in `raw`). */
export interface SenateTieBreaker {
  readonly byWhom: string;
  readonly option: VoteOption;
}

/** Everything one roll-call detail maps to. */
export interface SenateVoteRecord {
  readonly vote: SenateVoteRow;
  /** The bill votes.bill_id points to: the primary document, else the amendment's target. */
  readonly billLink: SenateBillLink | null;
  /**
   * Every other bill-type document (only possible on en bloc votes), deduplicated: each gets a
   * partial bills row too, so every bill-type document links to a bills row.
   */
  readonly otherBills: readonly SenateBillReference[];
  /** Tracked-state (Indiana) senators only, in document order. */
  readonly positions: readonly SenateVotePositionRow[];
  readonly positionResolution: PositionResolution;
  readonly tieBreaker: SenateTieBreaker | null;
  /** False ⇔ vote.passed is null because the vote_result phrase is unknown. */
  readonly outcomeRecognized: boolean;
}

/** What the mapper needs besides the document. */
export interface SenateVoteMappingContext {
  readonly congress: number;
  readonly session: CongressSession;
  /** What was requested; asserted against the document. */
  readonly voteNumber: number;
  readonly sourceUrl: string;
  /** Current 'lis' identifiers → legislator id. */
  readonly legislatorIdByLisId: ReadonlyMap<string, string>;
  /** Positions are stored for this state only ('IN'). */
  readonly trackedStateCode: string;
}

/** senate.gov's placeholder for an absent short title; treated as empty. */
export const NO_SHORT_TITLE_PLACEHOLDER = 'No short title on file';

type RollCall = RollCallVoteDocument['roll_call_vote'];
type RollCallMember = RollCall['members']['member'][number];

/** The first operand that is non-empty after collapsing whitespace, else null. */
function firstNonEmpty(...candidates: readonly (string | undefined)[]): string | null {
  for (const candidate of candidates) {
    const collapsed = candidate === undefined ? '' : collapseWhitespace(candidate);
    if (collapsed !== '') {
      return collapsed;
    }
  }
  return null;
}

function withoutPlaceholder(text: string | undefined): string | undefined {
  return text !== undefined &&
    collapseWhitespace(text).toLowerCase() === NO_SHORT_TITLE_PLACEHOLDER.toLowerCase()
    ? undefined
    : text;
}

interface CastTally {
  readonly yes: number;
  readonly no: number;
  readonly present: number;
  readonly notVoting: number;
}

/**
 * Pure. Never returns a partial record: an invariant violation (identity, timestamps, duplicate
 * members, unknown vote_cast, tally, bill number) throws SourceDataError with `invariant`. The
 * tally is checked over ALL members of the document; positions are then kept for the tracked
 * state only (Dakota, gate 1: Indiana-only positions for both chambers).
 */
export function mapRollCallVote(
  document: RollCallVoteDocument,
  context: SenateVoteMappingContext,
): SenateVoteRecord {
  const rollCall = document.roll_call_vote;
  const key = senateVoteSourceId(context.congress, context.session, context.voteNumber);
  const fail = (
    invariant: SenateXmlInvariant,
    detail: string,
    errorContext?: Readonly<Record<string, unknown>>,
  ): Error =>
    senateInvariantError({
      entity: 'senate-vote',
      key,
      invariant,
      detail,
      ...(errorContext === undefined ? {} : { context: errorContext }),
    });

  const documentVoteNumber = parseVoteNumber(rollCall.vote_number);
  if (
    Number(rollCall.congress) !== context.congress ||
    Number(rollCall.session) !== context.session ||
    documentVoteNumber !== context.voteNumber
  ) {
    throw fail(
      'vote-identity-mismatch',
      `document is ${rollCall.congress}-${rollCall.session}-${rollCall.vote_number}`,
    );
  }

  const readTimestamp = (field: 'vote_date' | 'modify_date', value: string): SenateTimestamp => {
    const parsed = parseSenateTimestamp(value);
    if (!parsed.ok) {
      throw fail('invalid-timestamp', `${field} '${value}': ${parsed.error.reason}`, {
        field,
        reason: parsed.error.reason,
        value,
      });
    }
    return parsed.value;
  };
  const voted = readTimestamp('vote_date', rollCall.vote_date);
  const modified =
    rollCall.modify_date === undefined ? null : readTimestamp('modify_date', rollCall.modify_date);

  const question = flattenSenateQuestion(rollCall.question);
  const result = collapseWhitespace(rollCall.vote_result);
  const passed = classifySenateVoteOutcome(result);
  const sourceDocuments = rollCall.document ?? [];
  const sourceAmendments = rollCall.amendment ?? [];
  const primaryDocument = sourceDocuments[0];
  const primaryAmendment = sourceAmendments[0];
  const counts = {
    yes: parseTallyCount(rollCall.count.yeas),
    no: parseTallyCount(rollCall.count.nays),
    present: parseTallyCount(rollCall.count.present),
    notVoting: parseTallyCount(rollCall.count.absent),
  };

  const members = rollCall.members.member;
  const castOptions = mapMemberOptions(members, fail);
  assertTally(castOptions, counts, fail);

  const vote: SenateVoteRow = {
    level: 'federal',
    chamber: 'senate',
    source: 'senate_gov',
    sourceId: key,
    rollCallNumber: context.voteNumber,
    congressSession: context.session,
    votedOn: voted.calendarDate,
    votedAt: voted.instant,
    question,
    motionKind: classifySenateMotionKind(question),
    description: firstNonEmpty(rollCall.vote_document_text, rollCall.vote_title),
    motionClassification: [],
    result,
    passed,
    majorityRequirement: firstNonEmpty(rollCall.majority_requirement),
    yesCount: counts.yes,
    noCount: counts.no,
    presentCount: counts.present,
    notVotingCount: counts.notVoting,
    documentType: firstNonEmpty(primaryDocument?.document_type),
    documentNumber: firstNonEmpty(primaryDocument?.document_number),
    documents: sourceDocuments.map((sourceDocument) => ({
      type: collapseWhitespace(sourceDocument.document_type),
      number: firstNonEmpty(sourceDocument.document_number),
      title: firstNonEmpty(sourceDocument.document_title, sourceDocument.document_short_title),
    })),
    amendmentNumber: firstNonEmpty(primaryAmendment?.amendment_number),
    sourceUrl: context.sourceUrl,
    sourceUpdatedAt: modified?.instant ?? null,
    contentSha256: contentSha256(document),
    raw: document,
  };

  const billLink = findBillLink(rollCall, context.congress, fail);
  const tracked = castOptions.filter(({ member }) => member.state === context.trackedStateCode);
  const positions = tracked.map(
    ({ member, option }): SenateVotePositionRow => ({
      legislatorId: context.legislatorIdByLisId.get(member.lis_member_id) ?? null,
      voterKey: member.lis_member_id,
      voterName: collapseWhitespace(member.member_full),
      option,
      rawOption: member.vote_cast,
      party: normalizePartyName(member.party),
    }),
  );
  return {
    vote,
    billLink,
    otherBills: findOtherBills(rollCall, context.congress, billLink, fail),
    positions,
    positionResolution: {
      resolved: positions.filter((position) => position.legislatorId !== null).length,
      untracked: members.length - tracked.length,
      unresolved: positions
        .filter((position) => position.legislatorId === null)
        .map((position) => ({ lisMemberId: position.voterKey, memberFull: position.voterName })),
    },
    tieBreaker: mapTieBreaker(rollCall.tie_breaker, fail),
    outcomeRecognized: passed !== null,
  };
}

type Fail = (
  invariant: SenateXmlInvariant,
  detail: string,
  errorContext?: Readonly<Record<string, unknown>>,
) => Error;

function mapMemberOptions(
  members: readonly RollCallMember[],
  fail: Fail,
): readonly { readonly member: RollCallMember; readonly option: VoteOption }[] {
  const seen = new Set<string>();
  return members.map((member) => {
    if (seen.has(member.lis_member_id)) {
      throw fail('duplicate-member', `${member.lis_member_id} is listed twice`, {
        lisMemberId: member.lis_member_id,
      });
    }
    seen.add(member.lis_member_id);
    const option = toVoteOption(member.vote_cast);
    if (option === 'other') {
      throw fail('unknown-vote-cast', `'${member.vote_cast}' for ${member.lis_member_id}`, {
        value: member.vote_cast,
        lisMemberId: member.lis_member_id,
      });
    }
    return { member, option };
  });
}

function assertTally(
  castOptions: readonly { readonly option: VoteOption }[],
  counts: CastTally,
  fail: Fail,
): void {
  const countOf = (option: VoteOption): number =>
    castOptions.filter((cast) => cast.option === option).length;
  const tallied = {
    yes: countOf('yes'),
    no: countOf('no'),
    present: countOf('present'),
    notVoting: countOf('not_voting'),
  };
  // Options outside the four tallies (none today: toVoteOption never yields 'excused' for Senate text).
  const untallied =
    castOptions.length - (tallied.yes + tallied.no + tallied.present + tallied.notVoting);
  const comparisons = [
    ['yes', tallied.yes, 'yeas', counts.yes],
    ['no', tallied.no, 'nays', counts.no],
    ['present', tallied.present, 'present', counts.present],
    ['not_voting', tallied.notVoting, 'absent', counts.notVoting],
    ['other', untallied, 'no count', 0],
  ] as const;
  const broken = comparisons.filter(([, members, , published]) => members !== published);
  if (broken.length > 0) {
    throw fail(
      'tally-mismatch',
      broken
        .map(
          ([option, members, field, published]) => `${option} ${members} ≠ ${field} ${published}`,
        )
        .join(', '),
      { tallied, published: counts },
    );
  }
}

function findBillLink(rollCall: RollCall, congress: number, fail: Fail): SenateBillLink | null {
  const primaryDocument = rollCall.document?.[0];
  const primaryAmendment = rollCall.amendment?.[0];
  const titleFor = (key: BillKey): string =>
    firstNonEmpty(
      withoutPlaceholder(primaryDocument?.document_short_title),
      withoutPlaceholder(primaryDocument?.document_title),
      withoutPlaceholder(primaryAmendment?.amendment_to_document_short_title),
    ) ?? billDisplayIdentifier(key);
  const invalidNumber = (documentType: string, documentNumber: string): Error =>
    fail('invalid-bill-number', `${documentType} '${documentNumber}'`, {
      documentType,
      documentNumber,
    });

  if (
    primaryDocument !== undefined &&
    findBillTypeBySenateDocumentType(primaryDocument.document_type) !== undefined
  ) {
    const documentCongress =
      primaryDocument.document_congress === undefined
        ? congress
        : Number(primaryDocument.document_congress);
    const parsed = billKeyFromSenateDocument(
      primaryDocument.document_type,
      primaryDocument.document_number,
      documentCongress,
    );
    if (!parsed.ok) {
      throw invalidNumber(parsed.error.documentType, parsed.error.documentNumber);
    }
    if (parsed.value !== null) {
      return {
        key: parsed.value,
        via: 'document',
        title: titleFor(parsed.value),
        officialTitle: firstNonEmpty(primaryDocument.document_title),
      };
    }
  }
  if (primaryAmendment !== undefined) {
    const parsed = billKeyFromAmendmentTarget(
      primaryAmendment.amendment_to_document_number,
      congress,
    );
    if (!parsed.ok) {
      throw invalidNumber(parsed.error.documentType, parsed.error.documentNumber);
    }
    if (parsed.value !== null) {
      return {
        key: parsed.value,
        via: 'amendment-target',
        title: titleFor(parsed.value),
        officialTitle: firstNonEmpty(primaryDocument?.document_title),
      };
    }
  }
  return null;
}

function findOtherBills(
  rollCall: RollCall,
  congress: number,
  primary: SenateBillLink | null,
  fail: Fail,
): readonly SenateBillReference[] {
  const seen = new Set(primary === null ? [] : [billSourceId(primary.key)]);
  return (rollCall.document ?? [])
    .slice(1)
    .flatMap((sourceDocument): readonly SenateBillReference[] => {
      const documentCongress =
        sourceDocument.document_congress === undefined
          ? congress
          : Number(sourceDocument.document_congress);
      const parsed = billKeyFromSenateDocument(
        sourceDocument.document_type,
        sourceDocument.document_number,
        documentCongress,
      );
      if (!parsed.ok) {
        throw fail(
          'invalid-bill-number',
          `${parsed.error.documentType} '${parsed.error.documentNumber}'`,
          {
            documentType: parsed.error.documentType,
            documentNumber: parsed.error.documentNumber,
          },
        );
      }
      if (parsed.value === null || seen.has(billSourceId(parsed.value))) {
        return [];
      }
      seen.add(billSourceId(parsed.value));
      return [
        {
          key: parsed.value,
          title:
            firstNonEmpty(
              withoutPlaceholder(sourceDocument.document_short_title),
              withoutPlaceholder(sourceDocument.document_title),
            ) ?? billDisplayIdentifier(parsed.value),
          officialTitle: firstNonEmpty(sourceDocument.document_title),
        },
      ];
    });
}

function mapTieBreaker(tieBreaker: RollCall['tie_breaker'], fail: Fail): SenateTieBreaker | null {
  const byWhom = collapseWhitespace(tieBreaker.by_whom);
  const voteCast = collapseWhitespace(tieBreaker.tie_breaker_vote);
  if (byWhom === '' || voteCast === '') {
    return null;
  }
  const option = toVoteOption(voteCast);
  if (option === 'other') {
    throw fail('unknown-vote-cast', `tie_breaker_vote '${voteCast}'`, {
      value: voteCast,
      lisMemberId: null,
    });
  }
  return { byWhom, option };
}
