/**
 * `@just-us/geo/testing`: the geocoder fixtures and privacy helpers, for other packages' tests (the
 * web lookup route, M2-09). Test-only: production code never imports this subpath. The fixture
 * recorder is deliberately not re-exported (it calls the live Census when imported).
 */
export {
  type CascadeRecordings,
  type CascadeRoutes,
  LOCATION_REQUEST_FRAGMENTS,
  loadCascadeRecordings,
  pointLeakFragments,
  type RecordedPoint,
  type RoutedFetch,
  routedFetch,
  STATEHOUSE_ADDRESS_FRAGMENTS,
  statehouseGapRoutes,
} from './cascade-acceptance-support.js';
export {
  type FetchStep,
  failWithNetworkError,
  hangUntilAborted,
  respondJson,
  respondText,
} from './fake-fetch.js';
export {
  ALLEN_COUNTY_COURTHOUSE_FIXTURE,
  BROWN_COUNTY_COURTHOUSE_FIXTURE,
  GEOCODER_FIXTURE_ADDRESSES,
  type GeocoderFixtureAddress,
  NO_MATCH_FIXTURE,
  RESOLVED_GEOCODER_FIXTURES,
  STATEHOUSE_FALLBACK_PATH_FIXTURE,
  STATEHOUSE_FIXTURE,
  WEST_OHIO_STREET_FIXTURE,
} from './geocoder-fixture-addresses.js';
export { fixtureAddressInput, GEOCODER_FIXTURE_DIRECTORY } from './geocoder-fixtures.js';
export {
  findForbiddenFragments,
  findLocationLogKeys,
  LOCATION_LOG_KEY_PATTERN,
  LOG_KEYS_ALLOWED_DESPITE_PATTERN,
} from './lookup-command-harness.js';
export {
  insertStatehouseRoster,
  type RosterMember,
  type StatehouseRoster,
  type StatehouseRosterKey,
} from './lookup-test-data.js';
export { UNTOUCHABLE_DATABASE_MESSAGE, untouchableDatabase } from './untouchable-database.js';
