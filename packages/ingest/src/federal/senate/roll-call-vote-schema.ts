import { z } from 'zod';

/**
 * Boundary schema of `vote_{c}_{s}_{NNNNN}.xml`, derived from the recorded 119-2, 119-1 and 116-2
 * details. The schemas validate shape and format and never transform: with the shared parser every
 * leaf is a string and every empty element is ''. Objects are loose, so the output IS the parsed
 * document (unknown elements kept); it is what `votes.raw` stores and `content_sha256` hashes.
 */

/** A non-empty run of digits ('119', '00244'). */
export const DIGITS_PATTERN = /^\d+$/;
/** `<present/>` parses as ''. */
export const OPTIONAL_DIGITS_PATTERN = /^\d*$/;
/** 'S391'; all current ids are S + 3 digits. */
export const LIS_MEMBER_ID_PATTERN = /^S\d+$/;
/** Two-letter USPS state code ('IN'). */
export const STATE_CODE_PATTERN = /^[A-Z]{2}$/;
/** 'September 24, 2026,  01:45 PM': one or more spaces after the year comma (two observed). */
export const SENATE_TIMESTAMP_PATTERN = /^[A-Z][a-z]+ \d{1,2}, \d{4}, +\d{1,2}:\d{2} (?:AM|PM)$/;

/** A non-empty run of digits ('00244', '244'). */
export const digits = z.string().regex(DIGITS_PATTERN);
/** Digits or '' (an empty element). */
export const optionalDigits = z.string().regex(OPTIONAL_DIGITS_PATTERN);
const senateTimestamp = z.string().regex(SENATE_TIMESTAMP_PATTERN);

/** Plain text, or mixed content parsed as { '#text', measure } (the parser loses the order). */
export const senateQuestionSchema = z.union([
  z.string(),
  z.looseObject({ '#text': z.string().optional(), measure: z.string().optional() }),
]);
/** A parsed `<question>`. */
export type SenateQuestionNode = z.output<typeof senateQuestionSchema>;

const rollCallDocumentSchema = z.looseObject({
  /** Absent in 1989-era records. */
  document_congress: digits.optional(),
  /** 'PN' | 'S.' | 'H.R.' | 'S.Amdt.' | … */
  document_type: z.string(),
  /** '89' | '999-1' | '' (S.Amdt.) */
  document_number: z.string(),
  document_name: z.string(),
  document_title: z.string(),
  document_short_title: z.string(),
});

const rollCallAmendmentSchema = z.looseObject({
  /** 'S.Amdt. 6776' | '' */
  amendment_number: z.string(),
  amendment_to_amendment_number: z.string(),
  amendment_to_amendment_to_amendment_number: z.string().optional(),
  /** 'S. 4668': the bill of an amendment vote. */
  amendment_to_document_number: z.string(),
  /** Often the placeholder 'No short title on file'. */
  amendment_to_document_short_title: z.string(),
  amendment_purpose: z.string(),
});

const rollCallMemberSchema = z.looseObject({
  /** 'Young (R-IN)' */
  member_full: z.string().min(1),
  last_name: z.string(),
  first_name: z.string(),
  /** 'R' | 'D' | 'I' */
  party: z.string().min(1),
  state: z.string().regex(STATE_CODE_PATTERN),
  /** Vocabulary checked in the mapper. */
  vote_cast: z.string().min(1),
  lis_member_id: z.string().regex(LIS_MEMBER_ID_PATTERN),
});

/** One roll-call detail document. */
export const rollCallVoteDocumentSchema = z.looseObject({
  roll_call_vote: z.looseObject({
    congress: digits,
    session: digits,
    congress_year: digits,
    /** Unpadded here ('241'), padded in the menu. */
    vote_number: digits,
    vote_date: senateTimestamp,
    /** Absent in 1989-era records. */
    modify_date: senateTimestamp.optional(),
    vote_question_text: z.string(),
    vote_document_text: z.string(),
    vote_result_text: z.string(),
    /** Also present on en bloc details. */
    question: senateQuestionSchema,
    vote_title: z.string(),
    /** '1/2' | '3/5' | '2/3' */
    majority_requirement: z.string(),
    vote_result: z.string().min(1),
    /** Forced array; 74 on an en bloc vote. */
    document: z.array(rollCallDocumentSchema).optional(),
    /** Forced array; paired with `document` by index. */
    amendment: z.array(rollCallAmendmentSchema).optional(),
    count: z.looseObject({
      yeas: optionalDigits,
      nays: optionalDigits,
      present: optionalDigits,
      absent: optionalDigits,
    }),
    tie_breaker: z.looseObject({ by_whom: z.string(), tie_breaker_vote: z.string() }),
    members: z.looseObject({ member: z.array(rollCallMemberSchema).min(1) }),
  }),
});
/** The validated detail document (also `votes.raw`). */
export type RollCallVoteDocument = z.output<typeof rollCallVoteDocumentSchema>;

/** Elements that must parse as arrays even with one child. */
export const ROLL_CALL_VOTE_ARRAY_PATHS = [
  'roll_call_vote.document',
  'roll_call_vote.amendment',
  'roll_call_vote.members.member',
] as const;
