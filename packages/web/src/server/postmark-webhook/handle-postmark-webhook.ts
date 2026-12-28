/**
 * POST /hooks/postmark (M4-02 §4.3). Never throws, answers with an empty body and writes one log line.
 * The status decides what Postmark does: it drops an event after a 4xx and retries after a 5xx for
 * about 51 minutes. The daily reconcile finds whatever was dropped.
 */
import { applyDeliveryEvent, parsePostmarkWebhook, toDeliveryEvent } from '@just-us/mail';
import { assertNever, createLogger } from '@just-us/shared';
import { declaresOversizedBody, isBodyLimitError } from '../oversized-body.js';
import { hasWebhookCredentials } from './webhook-credentials.js';
import { describeWebhookError, type WebhookOutcome, writeWebhookLog } from './webhook-log.js';
import { WEBHOOK_LOG_COMPONENT, type WebhookServices } from './webhook-services.js';

const BYTES_PER_KIBIBYTE = 1_024;
export const WEBHOOK_BODY_LIMIT_BYTES = 16 * BYTES_PER_KIBIBYTE;

const STATUS_BY_OUTCOME = {
  applied: 200,
  unchanged: 200,
  'no-subscriber': 200,
  ignored: 200,
  'bad-credentials': 401,
  'not-an-event': 422,
  'unexpected-shape': 422,
  'body-too-large': 413,
  'not-configured': 404,
  'wrong-method': 404,
  failed: 503,
} as const satisfies Readonly<Record<WebhookOutcome, number>>;

interface WebhookResult {
  readonly outcome: WebhookOutcome;
  readonly recordType: string | null;
}

const withoutRecordType = (outcome: WebhookOutcome): WebhookResult => ({
  outcome,
  recordType: null,
});

/** The body's text, or null when it is over the limit. */
async function readLimitedBody(request: Request): Promise<string | null> {
  if (declaresOversizedBody(request, WEBHOOK_BODY_LIMIT_BYTES)) {
    return null;
  }
  try {
    const bytes = await request.arrayBuffer();
    return bytes.byteLength > WEBHOOK_BODY_LIMIT_BYTES ? null : new TextDecoder().decode(bytes);
  } catch (error) {
    if (isBodyLimitError(error)) {
      return null;
    }
    throw error;
  }
}

/** Undefined for text that is not JSON. The parser's error quotes the text, so it goes no further. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function decideOutcome(services: WebhookServices, request: Request): Promise<WebhookResult> {
  if (request.method !== 'POST') {
    return withoutRecordType('wrong-method');
  }
  const { mail, clock } = services;
  if (mail === null) {
    return withoutRecordType('not-configured');
  }
  if (!hasWebhookCredentials(request.headers.get('authorization'), mail.credentials)) {
    return withoutRecordType('bad-credentials');
  }
  const body = await readLimitedBody(request);
  if (body === null) {
    return withoutRecordType('body-too-large');
  }
  const parsed = parsePostmarkWebhook(parseJson(body));
  if (!parsed.ok) {
    const problem = parsed.error;
    switch (problem.kind) {
      case 'not-an-event':
        return withoutRecordType('not-an-event');
      case 'unused-event':
        return { outcome: 'ignored', recordType: problem.recordTypeLabel };
      case 'unexpected-shape':
        return { outcome: 'unexpected-shape', recordType: problem.recordType };
      default:
        return assertNever(problem, 'Unhandled webhook problem');
    }
  }
  const recordType = parsed.value.RecordType;
  const event = toDeliveryEvent(parsed.value);
  if (event === null) {
    return { outcome: 'ignored', recordType };
  }
  const outcome = await applyDeliveryEvent(await mail.database(), event, new Date(clock.now()));
  return { outcome, recordType };
}

function respond(outcome: WebhookOutcome): Response {
  return new Response(null, {
    status: STATUS_BY_OUTCOME[outcome],
    headers: {
      'Cache-Control': 'no-store',
      ...(outcome === 'bad-credentials' ? { 'WWW-Authenticate': 'Basic realm="postmark"' } : {}),
    },
  });
}

const NO_ERROR = { errorName: null, errorCode: null } as const;

/** `getServices` is called inside: a bad environment is a logged 503, never an error page. */
export async function handlePostmarkWebhook(
  getServices: () => WebhookServices,
  request: Request,
): Promise<Response> {
  let services: WebhookServices;
  try {
    services = getServices();
  } catch (error) {
    writeWebhookLog(createLogger({ bindings: { component: WEBHOOK_LOG_COMPONENT } }), {
      ...withoutRecordType('failed'),
      httpStatus: STATUS_BY_OUTCOME.failed,
      durationMs: 0,
      ...describeWebhookError(error),
    });
    return respond('failed');
  }
  const { logger, clock } = services;
  const startedAt = clock.now();
  const finish = (
    result: WebhookResult,
    error: ReturnType<typeof describeWebhookError> = NO_ERROR,
  ): Response => {
    writeWebhookLog(logger, {
      recordType: result.recordType,
      outcome: result.outcome,
      httpStatus: STATUS_BY_OUTCOME[result.outcome],
      durationMs: clock.now() - startedAt,
      ...error,
    });
    return respond(result.outcome);
  };
  try {
    return finish(await decideOutcome(services, request));
  } catch (error) {
    return finish(withoutRecordType('failed'), describeWebhookError(error));
  }
}
