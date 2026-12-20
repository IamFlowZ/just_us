/**
 * Every resident-facing sentence the lookup writes, in one file for review: plain language, neutral,
 * no blame, no Census jargon. The form's own words live beside the island (it may import nothing from
 * the server) and are re-exported here. The no-match guidance is the approved M1-14 text from
 * @just-us/geo, used verbatim.
 */
import type { CensusDistrictSeat, GeocoderBenchmark } from '@just-us/geo';
import { LOOKUP_FORM_COPY } from '../../components/lookup/lookup-form-validation.js';

export { LOOKUP_FORM_COPY };

const SECONDS_PER_MINUTE = 60;

/** How the copy names the district behind each Census seat. */
const SEAT_DESCRIPTIONS = {
  congressional: 'congressional district',
  stateSenate: 'state senate district',
  stateHouse: 'state house district',
} as const satisfies Readonly<Record<CensusDistrictSeat, string>>;

/** "about a minute" for up to 60 s, otherwise "N minutes". */
function describeWait(retryAfterSeconds: number): string {
  const minutes = Math.ceil(retryAfterSeconds / SECONDS_PER_MINUTE);
  return minutes <= 1 ? 'about a minute' : `${minutes} minutes`;
}

export const LOOKUP_COPY = {
  site: {
    description:
      'Enter your address to find your U.S. Representative, U.S. Senators, State Senator, and State Representative.',
  },
  formPage: {
    title: 'Find your legislators',
    intro:
      'We send your address to the U.S. Census Bureau to find your districts. We do not save it.',
  },
  home: {
    formHeading: 'Find your legislators',
  },
  resolved: {
    title: 'Your legislators',
    matchedLead: 'The address the Census Bureau matched:',
    addressList: {
      current: 'The Census Bureau found it in its current address list.',
      census2020: 'The Census Bureau found it in its 2020 Census address list.',
    } as const satisfies Readonly<Record<GeocoderBenchmark, string>>,
    fallbackNote:
      "The Census Bureau's current address list did not include this address, so we found it in its 2020 Census address list. Your districts come from the current district maps.",
    zipNotice:
      'The ZIP code in this match is different from the one you entered. Check that this is your address.',
    notYourAddress: 'Not your address? Look up another address.',
    asOf: (displayDate: string): string => `Legislators serving on ${displayDate}.`,
    groups: {
      congress: 'In Congress',
      generalAssembly: 'In the Indiana General Assembly',
    },
    offices: {
      congressional: 'U.S. Representative',
      usSenate: 'U.S. Senator',
      stateSenate: 'State Senator',
      stateHouse: 'State Representative',
    },
    vacancy: 'We have no one on record for this seat today.',
    anotherAddress: 'Look up another address',
  },
  miss: {
    titles: {
      'no-match': 'We could not find that address',
      ambiguous: 'That address matches more than one place',
      'outside-indiana': 'That address is outside Indiana',
      'layer-missing': 'We could not find your districts',
      'placeholder-district': 'We could not find your districts',
    },
    ambiguous: (matchCount: number): string =>
      `The Census found ${matchCount} places that match that address. Add the city and ZIP code so it matches only one.`,
    outsideIndiana: 'That address is outside Indiana. This site covers Indiana only.',
    placeholderDistrict: (seat: CensusDistrictSeat): string =>
      `The Census places that address outside every ${SEAT_DESCRIPTIONS[seat]}. This can happen for a location on water or at the edge of a map. Check the address and try again.`,
    layerMissing: (seat: CensusDistrictSeat): string =>
      `The Census did not return your ${SEAT_DESCRIPTIONS[seat]}, so we cannot find your legislators right now. Please try again later.`,
    fallbackNote: 'This match came from the 2020 Census address list.',
    tryAgainHeading: 'Try another address',
  },
  problems: {
    titles: {
      'invalid-address': 'Error: Check your address',
      'malformed-form': 'Error: We could not read the form',
      'body-too-large': 'Use the lookup form',
      'unsupported-content-type': 'Use the lookup form',
      'method-not-allowed': 'Use the lookup form',
      'rate-limited': 'Too many lookups',
      busy: 'The lookup is busy',
      'census-unavailable': 'The Census address service is not responding',
      'client-gone': 'The Census address service is not responding',
      'census-contract-violation': 'Something went wrong',
      'district-reference': 'Something went wrong',
      failed: 'Something went wrong',
    },
    malformedForm: 'We could not read that form. Enter your street address, city, and ZIP code.',
    useTheForm: 'This page only accepts the lookup form.',
    goToForm: 'Go to the lookup form',
    rateLimited: (retryAfterSeconds: number): string =>
      `You have looked up many addresses in a short time. To keep this service working for everyone, please wait ${describeWait(retryAfterSeconds)} and try again. If you share an internet connection, such as at a library, other people's lookups count too.`,
    busy: 'Many people are looking up addresses right now. Please try again in a minute.',
    censusUnavailable:
      "We could not reach the U.S. Census Bureau's address service, which we use to find your districts. This is usually temporary. Please try again in a few minutes. Your address was not saved.",
    error:
      'Something went wrong on our side, and we could not look up your districts. The problem has been recorded. Please try again later. Your address was not saved.',
  },
} as const;
