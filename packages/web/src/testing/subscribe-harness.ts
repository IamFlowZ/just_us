/** Services for the sign-up handlers' tests: a fake sender, no network, and every log line captured. */
import type { DatabaseExecutor } from '@just-us/db';
import type { EmailAddress, Sender } from '@just-us/mail';
import { createFakeSender, type FakeSender } from '@just-us/mail/testing';
import { createLogger, createSecret } from '@just-us/shared';
import { createClientRateLimiter } from '../server/lookup/client-rate-limiter.js';
import { signDistrictSelection } from '../server/subscribe/district-selection.js';
import type { SubscribeServices } from '../server/subscribe/subscribe-services.js';
import { SUBSCRIBE_SETTINGS } from '../server/subscribe/subscribe-settings.js';
import { TEST_ORIGIN } from './lookup-handler-harness.js';

export const SUBSCRIBE_NOW = Date.parse('2026-12-28T12:00:00.000Z');
export const SUBSCRIBE_SITE_ORIGIN = 'https://site.example.invalid';
export const SUBSCRIBE_FORM_SECRET = createSecret(
  'SUBSCRIBE_FORM_SECRET',
  'form-secret-of-this-test-0123456789',
);
export const TEST_SELECTION = {
  districtIds: [
    '0199a1b2-0000-7000-8000-000000000001',
    '0199a1b2-0000-7000-8000-000000000002',
    '0199a1b2-0000-7000-8000-000000000003',
    '0199a1b2-0000-7000-8000-000000000004',
  ],
  districtCycle: '2022',
} as const;

export function signedTestSelection(now: number = SUBSCRIBE_NOW): string {
  return signDistrictSelection(TEST_SELECTION, SUBSCRIBE_FORM_SECRET, now);
}

export interface SubscribeHarness {
  readonly services: SubscribeServices;
  readonly fakeSender: FakeSender;
  readonly liftedAddresses: readonly string[];
  readonly logRecords: () => readonly Readonly<Record<string, unknown>>[];
  readonly rawLog: () => string;
}

export function createSubscribeHarness(
  options: {
    readonly sender?: Sender;
    readonly database?: () => Promise<DatabaseExecutor>;
    readonly liftSuppression?: (email: EmailAddress) => Promise<void>;
    readonly isMailOn?: boolean;
    readonly isSignupOpen?: boolean;
  } = {},
): SubscribeHarness {
  const lines: string[] = [];
  const liftedAddresses: string[] = [];
  const fakeSender = createFakeSender();
  return {
    services: {
      logger: createLogger({
        level: 'trace',
        destination: { write: (line: string): void => void lines.push(line) },
      }),
      clock: { now: () => SUBSCRIBE_NOW },
      isSignupOpen: options.isSignupOpen ?? true,
      rateLimiter: createClientRateLimiter({
        policy: SUBSCRIBE_SETTINGS.perClientRateLimit,
        maxTrackedClients: SUBSCRIBE_SETTINGS.maxTrackedClients,
      }),
      mail:
        options.isMailOn === false
          ? null
          : {
              database: options.database ?? (async () => ({}) as DatabaseExecutor),
              sender: options.sender ?? fakeSender,
              liftSuppression:
                options.liftSuppression ??
                (async (email) => void liftedAddresses.push(email.reveal())),
              formSecret: SUBSCRIBE_FORM_SECRET,
              siteOrigin: SUBSCRIBE_SITE_ORIGIN,
            },
    },
    fakeSender,
    liftedAddresses,
    logRecords: () => lines.map((line) => JSON.parse(line) as Readonly<Record<string, unknown>>),
    rawLog: () => lines.join(''),
  };
}

export function subscribePost(fields: Readonly<Record<string, string>>): Request {
  return new Request(`${TEST_ORIGIN}/subscribe`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
}
