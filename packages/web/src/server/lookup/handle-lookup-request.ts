/**
 * The lookup route's orchestration: the only place its side effects happen, all through injected
 * services. It never throws (the Node adapter prints the request URL and the error to the console
 * for anything that escapes) and writes exactly one log line per request.
 */
import { checkZipCorrection, lookupLegislatorsForAddress, parseAddressInput } from '@just-us/geo';
import { readDataFreshness } from '../data-freshness.js';
import { parseLookupForm } from './lookup-form-schema.js';
import { toLookupLogRecord, writeLookupLog, writeServicesUnavailable } from './lookup-log.js';
import { classifyLookupFailure, type LookupOutcome } from './lookup-outcome.js';
import { type LookupResponsePlan, planLookupResponse } from './lookup-response.js';
import type { LookupServices } from './lookup-services.js';
import { LOOKUP_SETTINGS } from './lookup-settings.js';

export interface LookupRequestInput {
  /** Astro.request: its signal aborts when the client disconnects. */
  readonly request: Request;
  /** Astro.clientAddress. */
  readonly clientAddress: string;
}

const REDIRECTED_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);
const ACCEPTED_METHOD = 'POST';
const FORM_CONTENT_TYPES: ReadonlySet<string> = new Set([
  'application/x-www-form-urlencoded',
  'multipart/form-data',
]);
/** What the adapter's body limit throws (astro/dist/core/app/node.js limitAsyncIterable). */
const BODY_LIMIT_MESSAGE = /body size limit exceeded/i;
const MAX_CAUSE_DEPTH = 8;

/** The media type of a Content-Type header, lower-cased, without parameters. */
function mediaTypeOf(contentType: string | null): string {
  return (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
}

/** True when Content-Length already says the body is over the limit. */
function declaresOversizedBody(request: Request): boolean {
  const declared = Number(request.headers.get('content-length') ?? '');
  return Number.isFinite(declared) && declared > LOOKUP_SETTINGS.requestBodyLimitBytes;
}

/** True when `error` or a cause of it is the adapter's body-limit error. */
function isBodyLimitError(error: unknown, depth = 0): boolean {
  if (!(error instanceof Error) || depth > MAX_CAUSE_DEPTH) {
    return false;
  }
  return BODY_LIMIT_MESSAGE.test(error.message) || isBodyLimitError(error.cause, depth + 1);
}

/** Steps 1–8 of design §4.2: the outcome of one request. Every thrown value becomes an outcome. */
async function decideOutcome(
  services: LookupServices,
  input: LookupRequestInput,
): Promise<LookupOutcome> {
  const { request, clientAddress } = input;
  // 1. URL, then method. The query is only tested for emptiness, never read or logged.
  if (new URL(request.url).search !== '') {
    return { kind: 'query-rejected' };
  }
  if (REDIRECTED_METHODS.has(request.method)) {
    return { kind: 'method-redirect' };
  }
  if (request.method !== ACCEPTED_METHOD) {
    return { kind: 'method-not-allowed' };
  }
  // 2. Content type.
  if (!FORM_CONTENT_TYPES.has(mediaTypeOf(request.headers.get('content-type')))) {
    return { kind: 'unsupported-content-type' };
  }
  // 3. Body.
  if (declaresOversizedBody(request)) {
    return { kind: 'body-too-large' };
  }
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch (error) {
    return { kind: isBodyLimitError(error) ? 'body-too-large' : 'malformed-form' };
  }
  const form = parseLookupForm(formData);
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
    return { kind: 'resolved', lookup: result.value, zipCheck, freshness };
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
