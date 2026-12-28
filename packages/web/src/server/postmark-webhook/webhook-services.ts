/** What the webhook route touches, created once per server process on its first request. */
import type { Database } from '@just-us/db';
import { type Clock, createLogger, type Logger, systemClock } from '@just-us/shared';
import { loadMailEnvironment } from '../mail-environment.js';
import { getSubscriberDatabase } from '../subscriber-database.js';
import { loadWebEnvironment } from '../web-environment.js';
import type { WebhookCredentials } from './webhook-credentials.js';
import { writeSubscriberPoolError } from './webhook-log.js';

export const WEBHOOK_LOG_COMPONENT = 'web-postmark-webhook';

export interface WebhookMailServices {
  readonly credentials: WebhookCredentials;
  readonly database: () => Promise<Database>;
}

export interface WebhookServices {
  readonly logger: Logger;
  readonly clock: Pick<Clock, 'now'>;
  /** Null: mail is not configured, and the route answers 404. */
  readonly mail: WebhookMailServices | null;
}

/** Throws MailEnvironmentPartialError on a half-set environment, EnvValidationError on a bad one. */
export function createWebhookServices(
  source: Readonly<Record<string, string | undefined>> = process.env,
): WebhookServices {
  const logger = createLogger({
    level: loadWebEnvironment(source).LOG_LEVEL,
    bindings: { component: WEBHOOK_LOG_COMPONENT },
  });
  const environment = loadMailEnvironment(source);
  return Object.freeze({
    logger,
    clock: systemClock,
    mail:
      environment === null
        ? null
        : {
            credentials: environment,
            database: () =>
              getSubscriberDatabase(environment.SUBSCRIBE_DATABASE_URL, (error) =>
                writeSubscriberPoolError(logger, error),
              ),
          },
  });
}

let services: WebhookServices | undefined;

/** Memoised per server process. A failure is not: the next request reads the environment again. */
export function getWebhookServices(): WebhookServices {
  services ??= createWebhookServices();
  return services;
}
