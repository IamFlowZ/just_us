/**
 * POST /subscribe (M4-01 §4.1). Never throws: the adapter would print the request URL and the error.
 * Writes one log line. The answer does not wait for the mail, because waiting would make an address we
 * refuse answer faster than the others.
 */
import { parseEmailAddress, requestSubscription } from '@just-us/mail';
import { assertNever } from '@just-us/shared';
import { readFormRequest } from '../forms/read-form-request.js';
import { deliverConfirmation } from './deliver-confirmation.js';
import { verifyDistrictSelection } from './district-selection.js';
import { parseSubscribeForm } from './subscribe-form-schema.js';
import {
  describeSubscribeError,
  NO_SUBSCRIBE_ERROR,
  type SubscribeLogRecord,
  writeSubscribeLog,
  writeSubscribeServicesUnavailable,
} from './subscribe-log.js';
import { classifySubscribeFailure, type SubscribeOutcome } from './subscribe-outcome.js';
import { planSubscribeResponse, type SubscribeResponsePlan } from './subscribe-response.js';
import type { SubscribeServices } from './subscribe-services.js';
import { SUBSCRIBE_SETTINGS } from './subscribe-settings.js';

export interface SubscribeRequestInput {
  readonly request: Request;
  /** Astro.clientAddress: only the rate limiter sees it. */
  readonly clientAddress: string;
}

async function decideOutcome(
  services: SubscribeServices,
  { request, clientAddress }: SubscribeRequestInput,
): Promise<SubscribeOutcome> {
  if (!services.isSignupOpen) {
    return { kind: 'signup-closed' };
  }
  const read = await readFormRequest(request, SUBSCRIBE_SETTINGS.requestBodyLimitBytes);
  if (read.kind !== 'form') {
    return read;
  }
  const form = parseSubscribeForm(read.formData);
  if (form.kind === 'malformed') {
    return { kind: 'malformed-form' };
  }
  const { mail, clock, rateLimiter } = services;
  if (mail === null) {
    return { kind: 'mail-off' };
  }
  const now = clock.now();
  const selection = verifyDistrictSelection(form.rawSelection, mail.formSecret, now);
  if (!selection.ok) {
    return { kind: 'invalid-selection' };
  }
  const email = parseEmailAddress(form.rawEmail);
  if (!email.ok) {
    return { kind: 'invalid-email', reason: email.error, selectionValue: form.rawSelection };
  }
  // Last, so that a typing mistake costs nothing.
  const decision = rateLimiter.take(clientAddress, now);
  if (decision.kind === 'limited') {
    return { kind: 'rate-limited', retryAfterSeconds: decision.retryAfterSeconds };
  }
  const requested = await requestSubscription(await mail.database(), {
    email: email.value,
    selection: selection.value,
    now: new Date(now),
  });
  switch (requested.kind) {
    case 'send-confirmation':
      void deliverConfirmation(services, mail, requested);
      return { kind: 'accepted' };
    case 'complained':
    case 'recipient-capped':
    case 'service-capped':
      return { kind: requested.kind };
    default:
      return assertNever(requested, 'Unhandled subscription request');
  }
}

/** `getServices` is called inside: a bad environment is a logged 500 page, never an error the adapter prints. */
export async function handleSubscribeRequest(
  getServices: () => SubscribeServices,
  input: SubscribeRequestInput,
): Promise<SubscribeResponsePlan> {
  const recordOf = (
    outcome: SubscribeOutcome,
    plan: SubscribeResponsePlan,
    durationMs: number,
  ): SubscribeLogRecord => ({
    action: 'subscribe',
    outcome: outcome.kind,
    httpStatus: plan.status,
    durationMs,
    ...('error' in outcome ? describeSubscribeError(outcome.error) : NO_SUBSCRIBE_ERROR),
  });
  let services: SubscribeServices;
  try {
    services = getServices();
  } catch (error) {
    const failed: SubscribeOutcome = { kind: 'failed', error };
    const plan = planSubscribeResponse(failed);
    writeSubscribeServicesUnavailable(recordOf(failed, plan, 0));
    return plan;
  }
  const startedAt = services.clock.now();
  const outcome = await decideOutcome(services, input).catch(
    (error: unknown): SubscribeOutcome => ({ kind: classifySubscribeFailure(error), error }),
  );
  const plan = planSubscribeResponse(outcome);
  writeSubscribeLog(services.logger, recordOf(outcome, plan, services.clock.now() - startedAt));
  return plan;
}
