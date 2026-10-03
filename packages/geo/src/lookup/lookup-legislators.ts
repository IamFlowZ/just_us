/**
 * The two entry points M2 uses: from an address (benchmark cascade → districts → terms), and from
 * stored district codes. Both are read-only.
 */
import { type DatabaseExecutor, INDIANA_DISTRICT_CYCLE } from '@just-us/db';
import { type Clock, err, type HttpClient, ok, type Result } from '@just-us/shared';
import type { AddressInput } from '../address-input.js';
import type { DistrictCodeSet } from '../districts/district-seats.js';
import type { DistrictResolution, ResolutionMiss } from '../districts/resolve-districts.js';
import {
  assembleLegislatorLookup,
  type DistrictsBySeat,
  type LegislatorLookup,
} from './assemble-legislator-lookup.js';
import { assertCalendarDate, findCurrentLegislators } from './find-current-legislators.js';
import { assertCensusGeoidsMatch, findDistrictsByCodes } from './find-districts.js';
import { indianaCalendarDate } from './indiana-calendar-date.js';
import { resolveDistrictsForAddress } from './resolve-districts-for-address.js';

/** Options for {@link lookupLegislatorsForDistricts}. */
export interface DistrictLookupOptions {
  /** Indiana calendar date, 'YYYY-MM-DD'. */
  readonly asOfDate: string;
  /** Default INDIANA_DISTRICT_CYCLE ('2022'); M2 passes subscribers.district_cycle. */
  readonly cycle?: string | undefined;
}

async function lookupCurrentLegislators(
  db: DatabaseExecutor,
  districtsBySeat: DistrictsBySeat,
  asOfDate: string,
  cycle: string,
): Promise<LegislatorLookup> {
  const districtIds = [
    districtsBySeat.congressional.id,
    districtsBySeat.usSenate.id,
    districtsBySeat.stateSenate.id,
    districtsBySeat.stateHouse.id,
  ];
  const legislatorsByDistrictId = await findCurrentLegislators(db, districtIds, asOfDate);
  return assembleLegislatorLookup({
    districts: districtsBySeat,
    legislatorsByDistrictId,
    asOfDate,
    cycle,
  });
}

/**
 * For M2's stored districts (it keeps subscriber_districts.district_id; the codes are one join
 * away). No Census call and no GEOID cross-check, because there is no Census data on this path.
 * Throws DistrictReferenceError, or RangeError for a malformed asOfDate.
 */
export async function lookupLegislatorsForDistricts(
  db: DatabaseExecutor,
  codes: DistrictCodeSet,
  options: DistrictLookupOptions,
): Promise<LegislatorLookup> {
  assertCalendarDate(options.asOfDate, 'asOfDate');
  const cycle = options.cycle ?? INDIANA_DISTRICT_CYCLE;
  const districtsBySeat = await findDistrictsByCodes(db, codes, cycle);
  return lookupCurrentLegislators(db, districtsBySeat, options.asOfDate, cycle);
}

/** What {@link lookupLegislatorsForAddress} needs. */
export interface AddressLookupDependencies {
  /** One per process (M1-03 §4 rule 1). */
  readonly http: HttpClient;
  readonly db: DatabaseExecutor;
  /** asOfDate = indianaCalendarDate(clock.now()) */
  readonly clock: Pick<Clock, 'now'>;
}

/** Options for {@link lookupLegislatorsForAddress}. */
export interface AddressLookupOptions {
  readonly signal?: AbortSignal | undefined;
  /** Default INDIANA_DISTRICT_CYCLE ('2022'). */
  readonly cycle?: string | undefined;
}

/** A resolved address and its legislators. */
export interface AddressLookup {
  /** Codes, GEOIDs, map vintage, matched address (Secret), and which benchmark matched. */
  readonly resolution: DistrictResolution;
  readonly legislators: LegislatorLookup;
}

/**
 * Benchmark cascade (up to three Census requests, M1-14) → districts (with the GEOID cross-check)
 * → current legislators. A miss is returned before any database access. Throws
 * CensusGeographyContractError, DistrictReferenceError, the shared HTTP errors, and database errors
 * unchanged.
 */
export async function lookupLegislatorsForAddress(
  dependencies: AddressLookupDependencies,
  address: AddressInput,
  options: AddressLookupOptions = {},
): Promise<Result<AddressLookup, ResolutionMiss>> {
  const asOfDate = indianaCalendarDate(dependencies.clock.now());
  const cycle = options.cycle ?? INDIANA_DISTRICT_CYCLE;
  const resolution = await resolveDistrictsForAddress(dependencies.http, address, {
    signal: options.signal,
  });
  if (!resolution.ok) {
    return err(resolution.error);
  }
  const { districts: resolved } = resolution.value;
  const districtsBySeat = await findDistrictsByCodes(dependencies.db, resolved, cycle);
  assertCensusGeoidsMatch(districtsBySeat, resolved.censusGeoids);
  const legislators = await lookupCurrentLegislators(
    dependencies.db,
    districtsBySeat,
    asOfDate,
    cycle,
  );
  return ok(Object.freeze({ resolution: resolution.value, legislators }));
}
