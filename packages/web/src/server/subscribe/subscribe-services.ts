/** What the sign-up and link routes touch, created once per server process on the first request. */
import type { DatabaseExecutor } from '@just-us/db';
import {
  createPostmarkApi,
  createPostmarkSender,
  type EmailAddress,
  POSTMARK_BROADCAST_STREAM_DEFAULT,
  type Sender,
  toPostmarkStreamIds,
} from '@just-us/mail';
import {
  type Clock,
  createHttpClient,
  createLogger,
  type Logger,
  systemClock,
} from '@just-us/shared';
import { isDigestSignupOpen } from '../digest-signup-switch.js';
import { type ClientRateLimiter, createClientRateLimiter } from '../lookup/client-rate-limiter.js';
import { loadMailEnvironment, type MailEnvironment } from '../mail-environment.js';
import { writeSubscriberPoolError } from '../postmark-webhook/webhook-log.js';
import { UNSET_SITE_ORIGIN } from '../site-origin.js';
import { getSubscriberDatabase } from '../subscriber-database.js';
import { loadWebEnvironment } from '../web-environment.js';
import { type DistrictSelection, signDistrictSelection } from './district-selection.js';
import { SUBSCRIBE_LOG_COMPONENT } from './subscribe-log.js';
import { SUBSCRIBE_SETTINGS } from './subscribe-settings.js';

export interface SubscribeMailServices {
  /** The writer pool (M4-02 §7.2). */
  readonly database: () => Promise<DatabaseExecutor>;
  readonly sender: Sender;
  /** Asks Postmark to try a bounced address again. Throws when it will not. */
  readonly liftSuppression: (email: EmailAddress) => Promise<void>;
  readonly formSecret: MailEnvironment['SUBSCRIBE_FORM_SECRET'];
  /** Without a trailing slash; every link in the mail starts with it. */
  readonly siteOrigin: string;
}

export interface SubscribeServices {
  readonly logger: Logger;
  readonly clock: Pick<Clock, 'now'>;
  readonly rateLimiter: ClientRateLimiter;
  /** DIGEST_SIGNUP_OPEN of this release. Closed: no form, and /subscribe is not found. The link pages ignore it. */
  readonly isSignupOpen: boolean;
  /** Null: mail is off, so there is no form and the routes answer 503. */
  readonly mail: SubscribeMailServices | null;
}

/** What a caller may replace (the test-only fixture services); everything else is production's. */
export interface SubscribeServicesOverrides {
  readonly logger?: Logger;
  readonly sender?: Sender;
  readonly liftSuppression?: SubscribeMailServices['liftSuppression'];
}

function createMailServices(
  environment: MailEnvironment,
  siteOrigin: string,
  logger: Logger,
  overrides: SubscribeServicesOverrides,
): SubscribeMailServices {
  const api = createPostmarkApi({
    http: createHttpClient({ logger }),
    serverToken: environment.POSTMARK_SERVER_TOKEN,
    // Only the transactional stream is used here, and its id is fixed.
    streamIds: toPostmarkStreamIds(POSTMARK_BROADCAST_STREAM_DEFAULT),
  });
  return Object.freeze({
    database: () =>
      getSubscriberDatabase(environment.SUBSCRIBE_DATABASE_URL, (error) =>
        writeSubscriberPoolError(logger, error),
      ),
    sender: overrides.sender ?? createPostmarkSender(api),
    liftSuppression:
      overrides.liftSuppression ?? ((email) => api.deleteSuppressions('transactional', [email])),
    formSecret: environment.SUBSCRIBE_FORM_SECRET,
    siteOrigin,
  });
}

/**
 * `siteOrigin` is the build's. The placeholder of a build without SITE_ORIGIN counts as mail off, so no
 * mail can carry a dead link. Throws MailEnvironmentPartialError or EnvValidationError.
 */
export function createSubscribeServices(
  siteOrigin: string,
  source: Readonly<Record<string, string | undefined>> = process.env,
  overrides: SubscribeServicesOverrides = {},
): SubscribeServices {
  const logger =
    overrides.logger ??
    createLogger({
      level: loadWebEnvironment(source).LOG_LEVEL,
      bindings: { component: SUBSCRIBE_LOG_COMPONENT },
    });
  const environment = loadMailEnvironment(source);
  return Object.freeze({
    logger,
    clock: systemClock,
    isSignupOpen: isDigestSignupOpen(),
    rateLimiter: createClientRateLimiter({
      policy: SUBSCRIBE_SETTINGS.perClientRateLimit,
      maxTrackedClients: SUBSCRIBE_SETTINGS.maxTrackedClients,
    }),
    mail:
      environment === null || siteOrigin === UNSET_SITE_ORIGIN
        ? null
        : createMailServices(environment, siteOrigin, logger, overrides),
  });
}

let services: SubscribeServices | undefined;

/** Memoised per server process. A failure is not: the next request reads the environment again. */
export function getSubscribeServices(siteOrigin: string): SubscribeServices {
  services ??= createSubscribeServices(siteOrigin);
  return services;
}

/** The hidden field for these districts, or null when sign-up is closed or mail is off and the form is not shown. */
export function offerSubscription(
  { mail, isSignupOpen }: Pick<SubscribeServices, 'mail' | 'isSignupOpen'>,
  selection: DistrictSelection,
  now: number,
): string | null {
  return mail === null || !isSignupOpen
    ? null
    : signDistrictSelection(selection, mail.formSecret, now);
}
