/**
 * The two link pages (M4-01 §3.4, §4.2, §4.3). GET shows a button and reads nothing, because mail
 * scanners open links. POST acts; for the unsubscribe page that includes a mail program's RFC 8058
 * one-click POST, so the body is never parsed. Never throws, and writes one log line per POST.
 */
import { confirmSubscription, type LinkToken, parseLinkToken, unsubscribe } from '@just-us/mail';
import {
  describeSubscribeError,
  NO_SUBSCRIBE_ERROR,
  type SubscribeLogRecord,
  writeSubscribeLog,
  writeSubscribeServicesUnavailable,
} from './subscribe-log.js';
import {
  classifySubscribeFailure,
  type LinkAction,
  type LinkOutcome,
} from './subscribe-outcome.js';
import { planLinkResponse, type SubscribePagePlan } from './subscribe-response.js';
import type { SubscribeMailServices, SubscribeServices } from './subscribe-services.js';

export interface LinkRequestInput {
  readonly action: LinkAction;
  /** The request's method: nothing else of the request is used. */
  readonly method: string;
  /** The last path segment. */
  readonly rawToken: string | undefined;
}

const PAGE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);
const ACTING_METHOD = 'POST';

async function act(
  mail: SubscribeMailServices,
  action: LinkAction,
  token: LinkToken,
  now: Date,
): Promise<LinkOutcome> {
  const db = await mail.database();
  return {
    kind:
      action === 'confirm'
        ? await confirmSubscription(db, { token, now })
        : await unsubscribe(db, { token, now }),
  };
}

async function decideOutcome(
  { mail, clock }: SubscribeServices,
  { action, rawToken }: LinkRequestInput,
): Promise<LinkOutcome> {
  if (mail === null) {
    return { kind: 'mail-off' };
  }
  const token = parseLinkToken(rawToken);
  if (token === null) {
    return { kind: action === 'confirm' ? 'link-not-valid' : 'not-found' };
  }
  return act(mail, action, token, new Date(clock.now()));
}

export async function handleLinkRequest(
  getServices: () => SubscribeServices,
  input: LinkRequestInput,
): Promise<SubscribePagePlan> {
  const { action, method } = input;
  if (PAGE_METHODS.has(method)) {
    return planLinkResponse(action, { kind: 'button' });
  }
  if (method !== ACTING_METHOD) {
    return planLinkResponse(action, { kind: 'method-not-allowed' });
  }
  const recordOf = (
    outcome: LinkOutcome,
    plan: SubscribePagePlan,
    durationMs: number,
  ): SubscribeLogRecord => ({
    action,
    outcome: outcome.kind,
    httpStatus: plan.status,
    durationMs,
    ...('error' in outcome ? describeSubscribeError(outcome.error) : NO_SUBSCRIBE_ERROR),
  });
  let services: SubscribeServices;
  try {
    services = getServices();
  } catch (error) {
    const failed: LinkOutcome = { kind: 'failed', error };
    const plan = planLinkResponse(action, failed);
    writeSubscribeServicesUnavailable(recordOf(failed, plan, 0));
    return plan;
  }
  const startedAt = services.clock.now();
  const outcome = await decideOutcome(services, input).catch(
    (error: unknown): LinkOutcome => ({ kind: classifySubscribeFailure(error), error }),
  );
  const plan = planLinkResponse(action, outcome);
  writeSubscribeLog(services.logger, recordOf(outcome, plan, services.clock.now() - startedAt));
  return plan;
}
