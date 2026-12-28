/**
 * Test-only replacement for `@/server/subscribe/subscribe-services`, swapped in by the Vite alias in
 * astro.lookup-fixture.config.ts. Production wiring (limiter, database, signing), except that a mail is
 * appended to an outbox file and the logger writes at trace. Nothing here can reach Postmark.
 */
import { appendFile } from 'node:fs/promises';
import { createFakeSender } from '@just-us/mail/testing';
import { createLogger, loadEnvironment } from '@just-us/shared';
import { z } from 'zod';
import { SUBSCRIBE_LOG_COMPONENT } from '../server/subscribe/subscribe-log.js';
import {
  createSubscribeServices,
  type SubscribeServices,
} from '../server/subscribe/subscribe-services.js';

export { offerSubscription } from '../server/subscribe/subscribe-services.js';

/** The file that receives one JSON line per mail; the test reads the links from it. */
export const SUBSCRIBE_OUTBOX_VARIABLE = 'SUBSCRIBE_FIXTURE_OUTBOX';

const outboxEnvironmentSchema = z.object({ [SUBSCRIBE_OUTBOX_VARIABLE]: z.string().min(1) });

/** One line of the outbox. */
export interface OutboxMail {
  readonly to: string;
  readonly textBody: string;
  readonly oneClickUnsubscribeUrl: string | null;
}

let services: SubscribeServices | undefined;

export function getSubscribeServices(siteOrigin: string): SubscribeServices {
  if (services === undefined) {
    const fakeSender = createFakeSender();
    services = createSubscribeServices(siteOrigin, process.env, {
      logger: createLogger({
        level: 'trace',
        stream: 'stdout',
        pretty: false,
        bindings: { component: SUBSCRIBE_LOG_COMPONENT },
      }),
      sender: {
        send: async (message) => {
          const outbox = loadEnvironment(outboxEnvironmentSchema, process.env)[
            SUBSCRIBE_OUTBOX_VARIABLE
          ];
          const mail: OutboxMail = {
            to: message.to.reveal(),
            textBody: message.textBody,
            oneClickUnsubscribeUrl: message.oneClickUnsubscribeUrl?.href ?? null,
          };
          await appendFile(outbox, `${JSON.stringify(mail)}\n`);
          return fakeSender.send(message);
        },
      },
      liftSuppression: async () => undefined,
    });
  }
  return services;
}
