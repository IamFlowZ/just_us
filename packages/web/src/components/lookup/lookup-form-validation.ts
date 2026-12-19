/**
 * The address form's own rules and words, for the island (browser) and the server render alike. It
 * imports nothing: the island bundle must never pull in a workspace package. The rules mirror
 * parseAddressInput in @just-us/geo (whitespace collapsed, 1 to 100 characters); a test runs both over
 * the same cases. lookup-copy.ts re-exports the words, so every sentence is still reviewed in one place.
 */

/** The Census one-line address limit (CENSUS_ONELINE_ADDRESS_MAX_LENGTH in @just-us/geo). */
export const ADDRESS_MAX_CHARACTERS = 100;

/** The problems the form can show next to the field. Same words as INVALID_ADDRESS_REASONS. */
export const ADDRESS_FIELD_PROBLEMS = ['empty', 'too-long'] as const;

/** One of {@link ADDRESS_FIELD_PROBLEMS}. */
export type AddressFieldProblem = (typeof ADDRESS_FIELD_PROBLEMS)[number];

/** Element ids the form, its hint, its error and its error summary use. */
export const ADDRESS_FORM_IDS = {
  input: 'address',
  hint: 'address-hint',
  error: 'address-error',
  errorSummary: 'address-error-summary',
  errorSummaryTitle: 'address-error-summary-title',
  status: 'address-lookup-status',
} as const;

/** Every sentence the form shows. */
export const LOOKUP_FORM_COPY = {
  label: 'Your street address, city, and ZIP code',
  hint: 'For example: 200 W Washington St, Indianapolis, IN 46204',
  submit: 'Find my legislators',
  pending: 'Looking up your districts. This usually takes a few seconds.',
  errorSummaryTitle: 'There is a problem',
  errorPrefix: 'Error:',
  problems: {
    empty: 'Enter your street address, city, and ZIP code.',
    'too-long':
      'That address is longer than 100 characters, the most the Census accepts. Try leaving out an apartment or suite number.',
  },
} as const satisfies {
  readonly problems: Readonly<Record<AddressFieldProblem, string>>;
  readonly [key: string]: unknown;
};

const WHITESPACE_RUN = /\s+/g;

/** Pure. The problem with `value`, or null when the server would accept it. */
export function validateAddressField(value: string): AddressFieldProblem | null {
  const normalized = value.replace(WHITESPACE_RUN, ' ').trim();
  if (normalized.length === 0) {
    return 'empty';
  }
  return normalized.length > ADDRESS_MAX_CHARACTERS ? 'too-long' : null;
}
