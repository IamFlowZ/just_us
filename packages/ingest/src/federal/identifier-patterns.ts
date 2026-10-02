/**
 * The federal identifier formats, one definition each (M1-08): Congress.gov, the House Clerk,
 * senate.gov's member data and the congress-legislators files all validate against these.
 */

/** Bioguide ids: one capital letter and six digits ('Y000064'), the only member id Congress.gov exposes. */
export const BIOGUIDE_ID_PATTERN = /^[A-Z]\d{6}$/;

/** senate.gov LIS member ids: 'S' and digits ('S391'); all current ids are S + 3 digits. */
export const LIS_MEMBER_ID_PATTERN = /^S\d+$/;
