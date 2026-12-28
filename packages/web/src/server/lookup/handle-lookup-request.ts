/**
 * The lookup route's orchestration: the only place its side effects happen, all through injected
 * services. It never throws (the Node adapter prints the request URL and the error to the console
 * for anything that escapes) and writes exactly one log line per request.
 */
import {
  checkZipCorrection,
  type LegislatorLookup,
  lookupLegislatorsForAddress,
  parseAddressInput,
} from '@just-us/geo';
import { readDataFreshness } from '../data-freshness.js';
import { readFormRequest } from '../forms/read-form-request.js';
import { type DistrictSelection, toDistrictSelection } from '../subscribe/district-selection.js';
import { writeSubscriptionOfferFailure } from '../subscribe/subscribe-log.js';
import { parseLookupForm } from './lookup-form-schema.js';
import { toLookupLogRecord, writeLookupLog, writeServicesUnavailable } from './lookup-log.js';
import {
  classifyLookupFailure,
  type LookupOutcome,
  type SubscriptionOffer,
} from './lookup-outcome.js';
import { type LookupResponsePlan, planLookupResponse } from './lookup-response.js';
import type { LookupServices } from './lookup-services.js';
import { LOOKUP_SETTINGS } from './lookup-settings.js';

export interface LookupRequestInput {
  /** Astro.request: its signal aborts when the client disconnects. */
  readonly request: Request;
  /** Astro.clientAddress. */
  readonly clientAddress: string;
  /**
   * Signs the digest form's hidden field, or answers null when mail is off (M4-01 §4.1). Without it the
   * result has no form.
   */
  readonly offerSubscription?: (selection: DistrictSelection, now: number) => string | null;
}

/** The digest form's hidden field, or null for no form. A lookup never fails because of it. */
function subscriptionOfferFor(
  { logger, clock }: LookupServices,
  { offerSubscription }: LookupRequestInput,
  legislators: LegislatorLookup,
): SubscriptionOffer | null {
  try {
    const selectionValue =
      offerSubscription?.(toDistrictSelection(legislators), clock.now()) ?? null;
    return selectionValue === null ? null : { selectionValue };
  } catch (error) {
    writeSubscriptionOfferFailure(logger, error);
    return null;
  }
}

/** Steps 1–8 of design §4.2: the outcome of one request. Every thrown value becomes an outcome. */
async function decideOutcome(
  services: LookupServices,
  input: LookupRequestInput,
): Promise<LookupOutcome> {
  const { request, clientAddress } = input;
  // 1–3. URL, method, content type, body.
  const read = await readFormRequest(request, LOOKUP_SETTINGS.requestBodyLimitBytes);
  if (read.kind !== 'form') {
    return read;
  }
  const form = parseLookupForm(read.formData);
  if (form.kind === 'malformed') {
    return { kind: 'malformed-form' };
  }
  // 4. Address. The raw string goes no further; only the AddressInput Secret continues.
  const address = parseAddressInput(form.rawAddress);
  if (!address.ok) {
    return { kind: 'invalid-address', reason: address.error.reason };
  }
  // 5. Per-client rate limit (invalid input above cost no token: it never reaches the Census).
  const decision = services.rateLimiter.take(clientAddress, services.clock.now());
  if (decision.kind === 'limited') {
    return { kind: 'rate-limited', retryAfterSeconds: decision.retryAfterSeconds };
  }
  // 6. Global concurrency. The token is not refunded: retrying during overload is what the limit slows.
  const release = services.concurrencyGate.tryEnter();
  if (release === undefined) {
    return { kind: 'busy' };
  }
  // 7–8. The lookup under a deadline, then the result.
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(services.deadlineMs)]);
    // The database is acquired only once the address resolves: a miss needs none, so the no-match
    // guidance still shows while the database is down.
    const result = await lookupLegislatorsForAddress(
      { http: services.http, db: services.database, clock: services.clock },
      address.value,
      { signal },
    );
    if (!result.ok) {
      return { kind: 'miss', miss: result.error };
    }
    const zipCheck = checkZipCorrection(address.value, result.value.resolution.matchedAddress);
    const freshness = await readDataFreshness(await services.database());
    const subscriptionOffer = subscriptionOfferFor(services, input, result.value.legislators);
    return { kind: 'resolved', lookup: result.value, zipCheck, freshness, subscriptionOffer };
  } catch (error) {
    return { kind: classifyLookupFailure(error, request.signal.aborted), error };
  } finally {
    release();
  }
}

function plan(services: LookupServices, outcome: LookupOutcome): LookupResponsePlan {
  return planLookupResponse(outcome, { now: services.clock.now() });
}

/** The services, or the function that builds them (results.astro passes getLookupServices). */
export type LookupServicesSource = LookupServices | (() => LookupServices);

/**
 * Never throws: every failure becomes an outcome, and a failure while planning the page (an invalid
 * legislator slug) becomes `failed`. Writes exactly one log line. Building the services happens
 * inside this boundary too: a bad environment is a `failed` page (logged through the fallback
 * logger), never an error the adapter would print with the request URL.
 */
export async function handleLookupRequest(
  source: LookupServicesSource,
  input: LookupRequestInput,
): Promise<LookupResponsePlan> {
  let services: LookupServices;
  try {
    services = typeof source === 'function' ? source() : source;
  } catch (error) {
    const failed: LookupOutcome = { kind: 'failed', error };
    const failedPlan = planLookupResponse(failed, { now: Date.now() });
    writeServicesUnavailable(toLookupLogRecord(failed, failedPlan.status, 0));
    return failedPlan;
  }
  const startedAt = services.clock.now();
  let outcome: LookupOutcome;
  let responsePlan: LookupResponsePlan;
  try {
    outcome = await decideOutcome(services, input);
    responsePlan = plan(services, outcome);
  } catch (error) {
    outcome = { kind: 'failed', error };
    responsePlan = plan(services, outcome);
  }
  const httpStatus = responsePlan.status;
  writeLookupLog(
    services.logger,
    toLookupLogRecord(outcome, httpStatus, services.clock.now() - startedAt),
  );
  return responsePlan;
}
