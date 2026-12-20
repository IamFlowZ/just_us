/**
 * The bill page's closed vocabularies: plain names for bill types, chambers and parties (M2-07
 * §3.3). Each map is `as const satisfies` its key type, so a missing key is a compile error.
 */
import type { Chamber, GovernmentLevel } from '@just-us/db';
import { WebUnknownBillTypeError } from '../errors.js';
import type { SponsorshipRole } from '../read-models/sponsorship-roles.js';

/** Congress.gov bill types (bills.bill_type at the federal level). */
export const FEDERAL_BILL_TYPE_NAMES = {
  hr: 'House bill',
  s: 'Senate bill',
  hjres: 'House joint resolution',
  sjres: 'Senate joint resolution',
  hconres: 'House concurrent resolution',
  sconres: 'Senate concurrent resolution',
  hres: 'House resolution',
  sres: 'Senate resolution',
} as const;

/** Indiana bill types (bills.bill_type at the state level). */
export const INDIANA_BILL_TYPE_NAMES = {
  hb: 'House bill',
  sb: 'Senate bill',
  hjr: 'House joint resolution',
  sjr: 'Senate joint resolution',
  hcr: 'House concurrent resolution',
  scr: 'Senate concurrent resolution',
  hr: 'House resolution',
  sr: 'Senate resolution',
} as const;

const BILL_TYPE_NAMES_BY_LEVEL = {
  federal: FEDERAL_BILL_TYPE_NAMES,
  state: INDIANA_BILL_TYPE_NAMES,
} as const satisfies Record<GovernmentLevel, Readonly<Record<string, string>>>;

/** 'House bill'. Throws WebUnknownBillTypeError outside the level's vocabulary. */
export function billTypeName(level: GovernmentLevel, billType: string, slug: string): string {
  const names: Readonly<Record<string, string>> = BILL_TYPE_NAMES_BY_LEVEL[level];
  const name = Object.hasOwn(names, billType) ? names[billType] : undefined;
  if (name === undefined) {
    throw new WebUnknownBillTypeError(level, billType, slug);
  }
  return name;
}

export const CHAMBER_NAMES = { house: 'House', senate: 'Senate' } as const satisfies Record<
  Chamber,
  string
>;

/** Congress.gov party codes. Party is open text (schema rule 4): an unknown code is shown verbatim. */
export const PARTY_NAMES_BY_CODE = {
  R: 'Republican',
  D: 'Democratic',
  I: 'Independent',
  ID: 'Independent',
  L: 'Libertarian',
} as const satisfies Readonly<Record<string, string>>;

/** 'Republican' for 'R'; any other code verbatim. */
export function partyName(partyCode: string): string {
  const names: Readonly<Record<string, string>> = PARTY_NAMES_BY_CODE;
  return (Object.hasOwn(names, partyCode) ? names[partyCode] : undefined) ?? partyCode;
}

/** Postal codes of the states, DC and the territories that send members to Congress. */
export const STATE_NAMES_BY_CODE = {
  AL: 'Alabama',
  AK: 'Alaska',
  AZ: 'Arizona',
  AR: 'Arkansas',
  CA: 'California',
  CO: 'Colorado',
  CT: 'Connecticut',
  DE: 'Delaware',
  FL: 'Florida',
  GA: 'Georgia',
  HI: 'Hawaii',
  ID: 'Idaho',
  IL: 'Illinois',
  IN: 'Indiana',
  IA: 'Iowa',
  KS: 'Kansas',
  KY: 'Kentucky',
  LA: 'Louisiana',
  ME: 'Maine',
  MD: 'Maryland',
  MA: 'Massachusetts',
  MI: 'Michigan',
  MN: 'Minnesota',
  MS: 'Mississippi',
  MO: 'Missouri',
  MT: 'Montana',
  NE: 'Nebraska',
  NV: 'Nevada',
  NH: 'New Hampshire',
  NJ: 'New Jersey',
  NM: 'New Mexico',
  NY: 'New York',
  NC: 'North Carolina',
  ND: 'North Dakota',
  OH: 'Ohio',
  OK: 'Oklahoma',
  OR: 'Oregon',
  PA: 'Pennsylvania',
  RI: 'Rhode Island',
  SC: 'South Carolina',
  SD: 'South Dakota',
  TN: 'Tennessee',
  TX: 'Texas',
  UT: 'Utah',
  VT: 'Vermont',
  VA: 'Virginia',
  WA: 'Washington',
  WV: 'West Virginia',
  WI: 'Wisconsin',
  WY: 'Wyoming',
  DC: 'District of Columbia',
  AS: 'American Samoa',
  GU: 'Guam',
  MP: 'Northern Mariana Islands',
  PR: 'Puerto Rico',
  VI: 'U.S. Virgin Islands',
} as const satisfies Readonly<Record<string, string>>;

/** 'Texas' for 'TX'; any other code verbatim. */
export function stateName(stateCode: string): string {
  const names: Readonly<Record<string, string>> = STATE_NAMES_BY_CODE;
  return (Object.hasOwn(names, stateCode) ? names[stateCode] : undefined) ?? stateCode;
}

/**
 * Where the House member's seat is not a voting district of a state, Congress uses another title:
 * delegates for DC and four territories, a resident commissioner for Puerto Rico.
 */
const NON_STATE_HOUSE_TITLES = {
  DC: 'Del.',
  AS: 'Del.',
  GU: 'Del.',
  MP: 'Del.',
  VI: 'Del.',
  PR: 'Resident Commissioner',
} as const satisfies Readonly<Record<string, string>>;

/** 'Rep.' | 'Del.' | 'Resident Commissioner' | 'Sen.': the short title before a member's name. */
export function federalMemberTitle(isHouseMember: boolean, stateCode: string): string {
  if (!isHouseMember) {
    return 'Sen.';
  }
  const titles: Readonly<Record<string, string>> = NON_STATE_HOUSE_TITLES;
  return (Object.hasOwn(titles, stateCode) ? titles[stateCode] : undefined) ?? 'Rep.';
}

/** Display order of Indiana groups. SponsorshipRole is M2-05's (read-models/sponsorship-roles.ts). */
export const INDIANA_SPONSOR_ROLE_ORDER = [
  'author',
  'coauthor',
  'sponsor',
  'cosponsor',
] as const satisfies readonly SponsorshipRole[];

export const INDIANA_SPONSOR_ROLE_HEADINGS = {
  author: 'Authors',
  coauthor: 'Coauthors',
  sponsor: 'Sponsors in the second chamber',
  cosponsor: 'Cosponsors in the second chamber',
} as const satisfies Record<SponsorshipRole, string>;
