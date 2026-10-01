import { z } from 'zod';
import { digits, optionalDigits, senateQuestionSchema } from './roll-call-vote-schema.js';

/** '24-Sep': the menu prints no year. */
export const MENU_DAY_MONTH_PATTERN = /^\d{1,2}-[A-Z][a-z]{2}$/;

const menuMatterSchema = z.looseObject({
  issue: z.string(),
  question: senateQuestionSchema,
  result: z.string(),
});

/** `<vote data_available="no">` marks a secret-session entry: empty issue, question, result and tallies. */
export const MENU_DATA_UNAVAILABLE = 'no' as const;

const menuVoteSchema = z.looseObject({
  /** Absent normally; 'no' on secret-session entries (116-2 00216). */
  '@_data_available': z.string().optional(),
  /** Padded here ('00244'); parseVoteNumber accepts both forms. */
  vote_number: digits,
  vote_date: z.string().regex(MENU_DAY_MONTH_PATTERN),
  /** issue, question and result are absent on en bloc entries … */
  issue: z.string().optional(),
  question: senateQuestionSchema.optional(),
  result: z.string().optional(),
  /** … which carry matters instead. */
  en_bloc: z.looseObject({ matter: z.array(menuMatterSchema).min(1) }).optional(),
  vote_tally: z.looseObject({ yeas: optionalDigits, nays: optionalDigits }),
  title: z.string(),
});

/** `vote_menu_{c}_{s}.xml`. */
export const voteMenuDocumentSchema = z.looseObject({
  vote_summary: z.looseObject({
    congress: digits,
    session: digits,
    congress_year: digits,
    // A session with no votes yet would serialise <votes/> as ''. Unverified (no such file exists
    // today); accepted so the first run of a new session cannot fail on it.
    votes: z.union([z.literal(''), z.looseObject({ vote: z.array(menuVoteSchema) })]),
  }),
});
/** The validated menu document. */
export type VoteMenuDocument = z.output<typeof voteMenuDocumentSchema>;

/** Elements that must parse as arrays even with one child. */
export const VOTE_MENU_ARRAY_PATHS = [
  'vote_summary.votes.vote',
  'vote_summary.votes.vote.en_bloc.matter',
] as const;
