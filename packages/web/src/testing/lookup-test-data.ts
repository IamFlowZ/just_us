/**
 * Representative lookup outcomes for the route's unit and template tests, built from recorded data:
 * `server/lookup/fixtures/legislator-lookup-*.json` were captured from `lookupLegislatorsForDistricts`
 * against the dev database as the read-only web role on 2026-12-19 (IN-CD-07, IN-US-SEN, IN-SD-46,
 * IN-HD-97 for the Statehouse; IN-CD-03, IN-US-SEN, IN-SD-16, IN-HD-82 for the Allen County
 * Courthouse). The matched addresses are the public-building fixtures' Census echoes.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AddressLookup,
  DistrictSeat,
  GeocoderBenchmark,
  LegislatorLookup,
  MatchedAddress,
  ZipCheck,
} from '@just-us/geo';
import { createSecret } from '@just-us/shared';
import { z } from 'zod';
import type { DataFreshness } from '../server/data-freshness.js';
import type { LookupOutcome, SubscriptionOffer } from '../server/lookup/lookup-outcome.js';

const FIXTURE_DIRECTORY = fileURLToPath(new URL('../server/lookup/fixtures/', import.meta.url));

/** The Census's echo for the Indiana Statehouse (a public building, geo fixture). */
export const STATEHOUSE_MATCHED_ADDRESS_TEXT = '200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204';
/** The Census's echo for the Allen County Courthouse (a public building, geo fixture). */
export const ALLEN_COUNTY_MATCHED_ADDRESS_TEXT = '715 S CALHOUN ST, FORT WAYNE, IN, 46802';

/** The label geo gives a MatchedAddress (MATCHED_ADDRESS_SECRET_LABEL, not exported from the root). */
const MATCHED_ADDRESS_LABEL = 'matched-address';

const districtSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  level: z.enum(['federal', 'state']),
  chamber: z.enum(['house', 'senate']),
  number: z.number().nullable(),
  censusGeoid: z.string().nullable(),
  cycle: z.string(),
});

const legislatorSchema = z.object({
  legislatorId: z.string(),
  slug: z.string(),
  displayName: z.string(),
  party: z.string().nullable(),
  level: z.enum(['federal', 'state']),
  chamber: z.enum(['house', 'senate']),
  termStartOn: z.string(),
  termEndOn: z.string().nullable(),
});

const representationSchema = <Seat extends DistrictSeat>(seat: Seat) =>
  z.object({
    seat: z.literal(seat),
    district: districtSchema,
    seatCount: z.union([z.literal(1), z.literal(2)]),
    legislators: z.array(legislatorSchema),
  });

const legislatorLookupSchema = z.object({
  asOfDate: z.string(),
  cycle: z.string(),
  representations: z.object({
    congressional: representationSchema('congressional'),
    usSenate: representationSchema('usSenate'),
    stateSenate: representationSchema('stateSenate'),
    stateHouse: representationSchema('stateHouse'),
  }),
});

function loadLegislatorLookup(fileName: string): LegislatorLookup {
  return legislatorLookupSchema.parse(
    JSON.parse(readFileSync(join(FIXTURE_DIRECTORY, fileName), 'utf8')),
  );
}

/** The recorded Statehouse roster (five legislators). */
export const STATEHOUSE_LEGISLATORS = loadLegislatorLookup('legislator-lookup-statehouse.json');
/** The recorded Allen County roster (five legislators). */
export const ALLEN_COUNTY_LEGISLATORS = loadLegislatorLookup('legislator-lookup-allen-county.json');

export function matchedAddressOf(text: string): MatchedAddress {
  return createSecret(MATCHED_ADDRESS_LABEL, text);
}

/** An AddressLookup over a recorded roster; the GEOIDs follow the codes. */
export function addressLookupOf(input: {
  readonly legislators: LegislatorLookup;
  readonly matchedAddressText: string;
  readonly benchmark: GeocoderBenchmark;
}): AddressLookup {
  const { representations } = input.legislators;
  const geoidOf = (seat: 'congressional' | 'stateSenate' | 'stateHouse'): string =>
    representations[seat].district.censusGeoid ?? '';
  return {
    resolution: {
      districts: {
        congressional: representations.congressional.district.code,
        usSenate: representations.usSenate.district.code,
        stateSenate: representations.stateSenate.district.code,
        stateHouse: representations.stateHouse.district.code,
        censusGeoids: {
          congressional: geoidOf('congressional'),
          stateSenate: geoidOf('stateSenate'),
          stateHouse: geoidOf('stateHouse'),
        },
        mapVintage: { congressNumber: 120, stateSenateMapYear: 2026, stateHouseMapYear: 2026 },
      },
      matchedAddress: matchedAddressOf(input.matchedAddressText),
      benchmark: input.benchmark,
    },
    legislators: input.legislators,
  };
}

export const LOADED_FRESHNESS: DataFreshness = {
  kind: 'loaded',
  lastSuccessfulRunFinishedAt: new Date('2026-12-11T15:00:00.000Z'),
};

/** A resolved outcome over a recorded roster. */
export function resolvedOutcome(
  options: {
    readonly legislators?: LegislatorLookup;
    readonly matchedAddressText?: string;
    readonly benchmark?: GeocoderBenchmark;
    readonly zipCheck?: ZipCheck;
    readonly subscriptionOffer?: SubscriptionOffer | null;
  } = {},
): Extract<LookupOutcome, { readonly kind: 'resolved' }> {
  return {
    kind: 'resolved',
    lookup: addressLookupOf({
      legislators: options.legislators ?? STATEHOUSE_LEGISLATORS,
      matchedAddressText: options.matchedAddressText ?? STATEHOUSE_MATCHED_ADDRESS_TEXT,
      benchmark: options.benchmark ?? 'current',
    }),
    zipCheck: options.zipCheck ?? 'zip-unchanged',
    freshness: LOADED_FRESHNESS,
    subscriptionOffer: options.subscriptionOffer ?? null,
  };
}

/** The roster with one seat emptied (a vacancy, or data not yet ingested). */
export function withVacancy(lookup: LegislatorLookup, seat: DistrictSeat): LegislatorLookup {
  return {
    ...lookup,
    representations: {
      ...lookup.representations,
      [seat]: { ...lookup.representations[seat], legislators: [] },
    },
  };
}

/** The roster with an extra, overlapping holder in one seat (shown, never hidden). */
export function withOverlap(lookup: LegislatorLookup, seat: DistrictSeat): LegislatorLookup {
  const representation = lookup.representations[seat];
  const [first] = representation.legislators;
  if (first === undefined) {
    throw new Error(`the recorded ${seat} seat has no holder to overlap`);
  }
  const overlapping = {
    ...first,
    legislatorId: `${first.legislatorId}-overlap`,
    slug: `${first.slug}-overlap`,
    displayName: `${first.displayName} (overlapping term)`,
  };
  return {
    ...lookup,
    representations: {
      ...lookup.representations,
      [seat]: { ...representation, legislators: [...representation.legislators, overlapping] },
    },
  };
}

/** One outcome of every page kind, for exhaustive template and plan tests. */
export const EVERY_PAGE_OUTCOME: readonly (readonly [string, LookupOutcome])[] = [
  ['resolved current', resolvedOutcome()],
  [
    'resolved 2020 with the ZIP notice',
    resolvedOutcome({ benchmark: 'census2020', zipCheck: 'zip-changed' }),
  ],
  [
    'resolved with a vacancy',
    resolvedOutcome({ legislators: withVacancy(STATEHOUSE_LEGISLATORS, 'stateHouse') }),
  ],
  [
    'resolved Fort Wayne',
    resolvedOutcome({
      legislators: ALLEN_COUNTY_LEGISLATORS,
      matchedAddressText: ALLEN_COUNTY_MATCHED_ADDRESS_TEXT,
    }),
  ],
  [
    'no-match',
    { kind: 'miss', miss: { kind: 'no-match', benchmarksTried: ['current', 'census2020'] } },
  ],
  ['ambiguous', { kind: 'miss', miss: { kind: 'ambiguous', matchCount: 3, benchmark: 'current' } }],
  [
    'outside-indiana',
    { kind: 'miss', miss: { kind: 'outside-indiana', stateFips: '39', benchmark: 'current' } },
  ],
  [
    'layer-missing (2020)',
    {
      kind: 'miss',
      miss: {
        kind: 'layer-missing',
        seat: 'stateHouse',
        presentLayerKeys: [],
        benchmark: 'census2020',
      },
    },
  ],
  [
    'placeholder-district',
    {
      kind: 'miss',
      miss: {
        kind: 'placeholder-district',
        seat: 'congressional',
        censusGeoid: '18ZZ',
        benchmark: 'current',
      },
    },
  ],
  ['invalid empty', { kind: 'invalid-address', reason: 'empty' }],
  ['invalid too-long', { kind: 'invalid-address', reason: 'too-long' }],
  ['malformed form', { kind: 'malformed-form' }],
  ['413', { kind: 'body-too-large' }],
  ['415', { kind: 'unsupported-content-type' }],
  ['405', { kind: 'method-not-allowed' }],
  ['429', { kind: 'rate-limited', retryAfterSeconds: 60 }],
  ['busy', { kind: 'busy' }],
  ['Census down', { kind: 'census-unavailable', error: new Error('down') }],
  ['client gone', { kind: 'client-gone', error: new Error('gone') }],
  ['contract', { kind: 'census-contract-violation', error: new Error('contract') }],
  ['reference', { kind: 'district-reference', error: new Error('reference') }],
  ['error', { kind: 'failed', error: new Error('failed') }],
];
