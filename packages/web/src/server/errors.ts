/**
 * Stable codes and classes for the errors `@just-us/web` throws. Prefixed `WEB_` so codes stay
 * globally unique and greppable.
 */
import { JustUsError } from '@just-us/shared';
import { describeSiteOriginProblem } from './site-origin.js';
import type { LinkablePageType } from './site-routes.js';

export const WEB_ERROR_CODES = {
  WEB_DATABASE_ROLE_NOT_READ_ONLY: 'WEB_DATABASE_ROLE_NOT_READ_ONLY',
  WEB_DATABASE_UNAVAILABLE: 'WEB_DATABASE_UNAVAILABLE',
  MAIL_ENV_PARTIAL: 'MAIL_ENV_PARTIAL',
  WEB_SUBSCRIBER_ROLE_INVALID: 'WEB_SUBSCRIBER_ROLE_INVALID',
  WEB_SUBSCRIBER_DATABASE_UNAVAILABLE: 'WEB_SUBSCRIBER_DATABASE_UNAVAILABLE',
  WEB_PAGE_UNCLASSIFIED: 'WEB_PAGE_UNCLASSIFIED',
  WEB_ROLE_SCRIPT_INVALID_URL: 'WEB_ROLE_SCRIPT_INVALID_URL',
  WEB_SITE_ORIGIN_INVALID: 'WEB_SITE_ORIGIN_INVALID',
  WEB_RELEASE_MANIFEST_INVALID: 'WEB_RELEASE_MANIFEST_INVALID',
  WEB_RELEASE_SANITY_FAILED: 'WEB_RELEASE_SANITY_FAILED',
  WEB_RELEASE_BUILD_FAILED: 'WEB_RELEASE_BUILD_FAILED',
  WEB_STORED_DATA_INVALID: 'WEB_STORED_DATA_INVALID',
  WEB_ROUTE_KEY_INVALID: 'WEB_ROUTE_KEY_INVALID',
  WEB_SITE_READ_FAILED: 'WEB_SITE_READ_FAILED',
  WEB_ENUMERATION_MISMATCH: 'WEB_ENUMERATION_MISMATCH',
  WEB_UNOFFICIAL_SUMMARY: 'WEB_UNOFFICIAL_SUMMARY',
  WEB_SUMMARY_INVARIANT: 'WEB_SUMMARY_INVARIANT',
  WEB_UNKNOWN_BILL_TYPE: 'WEB_UNKNOWN_BILL_TYPE',
  WEB_MARKETING_KIT_INVALID: 'WEB_MARKETING_KIT_INVALID',
  WEB_SHARE_IMAGE_TEXT_INVALID: 'WEB_SHARE_IMAGE_TEXT_INVALID',
  WEB_SHARE_IMAGE_FONT_UNREADABLE: 'WEB_SHARE_IMAGE_FONT_UNREADABLE',
} as const;

export type WebErrorCode = (typeof WEB_ERROR_CODES)[keyof typeof WEB_ERROR_CODES];

/**
 * The build's database role can write, is a superuser, or can read subscriber data. The build stops:
 * a template bug must never be able to write, and private tables must never reach a page.
 */
export class WebDatabaseRoleNotReadOnlyError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_DATABASE_ROLE_NOT_READ_ONLY
> {
  readonly roleName: string;
  readonly violations: readonly string[];

  constructor(roleName: string, violations: readonly string[]) {
    super({
      code: WEB_ERROR_CODES.WEB_DATABASE_ROLE_NOT_READ_ONLY,
      message: [
        `The web database role "${roleName}" is not read-only. WEB_DATABASE_URL must name the role \`just web-role\` creates, never the owner:`,
        ...violations.map((violation) => `  - ${violation}`),
      ].join('\n'),
      context: { roleName, violations },
    });
    this.roleName = roleName;
    this.violations = Object.freeze([...violations]);
  }
}

/** The build could not connect to WEB_DATABASE_URL. The message names host:port/db, never credentials. */
export class WebDatabaseUnavailableError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_DATABASE_UNAVAILABLE
> {
  constructor(databaseDescription: string, cause: unknown) {
    const reason =
      cause instanceof Error && cause.message.length > 0 ? cause.message : String(cause);
    super({
      code: WEB_ERROR_CODES.WEB_DATABASE_UNAVAILABLE,
      message: `Cannot reach the web database at ${databaseDescription}: ${reason}. Start Postgres with \`just up\` and create the read-only login role with \`just web-role\`.`,
      cause,
      context: { database: databaseDescription },
    });
  }
}

/** Some of the mail variables are set and some are not (M4-02 §7.1). Names only, never a value. */
export class MailEnvironmentPartialError extends JustUsError<
  typeof WEB_ERROR_CODES.MAIL_ENV_PARTIAL
> {
  readonly missingVariables: readonly string[];

  constructor(missingVariables: readonly string[]) {
    super({
      code: WEB_ERROR_CODES.MAIL_ENV_PARTIAL,
      message: `The mail settings are only partly set. Set all of them or none. Missing: ${missingVariables.join(', ')}.`,
      context: { missingVariables },
    });
    this.missingVariables = Object.freeze([...missingVariables]);
  }
}

/**
 * SUBSCRIBE_DATABASE_URL's role can do more, or less, than write the three subscriber tables (M4-02
 * §7.2). Nothing is read or written through it.
 */
export class WebSubscriberRoleInvalidError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_SUBSCRIBER_ROLE_INVALID
> {
  readonly roleName: string;
  readonly violations: readonly string[];

  constructor(roleName: string, violations: readonly string[]) {
    super({
      code: WEB_ERROR_CODES.WEB_SUBSCRIBER_ROLE_INVALID,
      message: [
        `The subscriber database role "${roleName}" does not have exactly the rights it needs. SUBSCRIBE_DATABASE_URL must name the role \`just subscribe-role\` creates:`,
        ...violations.map((violation) => `  - ${violation}`),
      ].join('\n'),
      context: { roleName, violations },
    });
    this.roleName = roleName;
    this.violations = Object.freeze([...violations]);
  }
}

/** The server could not connect to SUBSCRIBE_DATABASE_URL. Names host:port/db, never credentials. */
export class WebSubscriberDatabaseUnavailableError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_SUBSCRIBER_DATABASE_UNAVAILABLE
> {
  constructor(databaseDescription: string, cause: unknown) {
    super({
      code: WEB_ERROR_CODES.WEB_SUBSCRIBER_DATABASE_UNAVAILABLE,
      message: `Cannot reach the subscriber database at ${databaseDescription}. Create its login role with \`just subscribe-role\`.`,
      cause,
      context: { database: databaseDescription },
    });
  }
}

/** `just web-role` or `just subscribe-role` cannot use its URL (no user or password, the owner's user). */
export class WebRoleScriptInvalidUrlError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_ROLE_SCRIPT_INVALID_URL
> {
  constructor(problem: string, urlVariable = 'WEB_DATABASE_URL') {
    super({
      code: WEB_ERROR_CODES.WEB_ROLE_SCRIPT_INVALID_URL,
      message: `${urlVariable} cannot be used for its login role: ${problem}`,
      context: { problem, urlVariable },
    });
  }
}

/**
 * SITE_ORIGIN is not a bare https origin. Thrown at config load, so the build fails before it
 * renders a page with the wrong canonical URL or an `allowedDomains` entry that matches nothing.
 * The value is included: an origin is public, never a secret.
 */
export class SiteOriginInvalidError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_SITE_ORIGIN_INVALID
> {
  readonly problem: string;

  constructor(value: string, problem: string) {
    super({
      code: WEB_ERROR_CODES.WEB_SITE_ORIGIN_INVALID,
      message: describeSiteOriginProblem(value, problem),
      context: { value, problem },
    });
    this.problem = problem;
  }
}

/** A release's release.json exists but does not parse. Loud: an operator forces a release or deploys. */
export class ReleaseManifestInvalidError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_RELEASE_MANIFEST_INVALID
> {
  readonly releaseName: string;
  readonly issuePaths: readonly string[];

  constructor(releaseName: string, issuePaths: readonly string[], cause?: unknown) {
    super({
      code: WEB_ERROR_CODES.WEB_RELEASE_MANIFEST_INVALID,
      message: `The manifest of release "${releaseName}" is invalid (${issuePaths.join(', ') || 'unreadable JSON'}). Run \`just-us-site-release --force\` or a deploy to replace the release.`,
      cause,
      context: { releaseName, issuePaths },
    });
    this.releaseName = releaseName;
    this.issuePaths = Object.freeze([...issuePaths]);
  }
}

/** A freshly built release failed the sanity check; it was removed and `current` was left alone. */
export class ReleaseSanityError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_RELEASE_SANITY_FAILED
> {
  readonly releaseName: string;
  readonly violations: readonly string[];

  constructor(releaseName: string, violations: readonly string[]) {
    super({
      code: WEB_ERROR_CODES.WEB_RELEASE_SANITY_FAILED,
      message: [
        `Release "${releaseName}" failed the sanity check and was not published; the current release stays:`,
        ...violations.map((violation) => `  - ${violation}`),
      ].join('\n'),
      context: { releaseName, violations },
    });
    this.releaseName = releaseName;
    this.violations = Object.freeze([...violations]);
  }
}

/** `astro build` exited non-zero. Its own stderr has already streamed to the journal. */
export class ReleaseBuildFailedError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_RELEASE_BUILD_FAILED
> {
  readonly exitCode: number | null;

  constructor(exitCode: number | null, signal?: string | null) {
    super({
      code: WEB_ERROR_CODES.WEB_RELEASE_BUILD_FAILED,
      message: `astro build failed (${exitCode === null ? `signal ${signal ?? 'unknown'}` : `exit code ${exitCode}`}); its output is above in the same log.`,
      context: { exitCode, signal: signal ?? null },
    });
    this.exitCode = exitCode;
  }
}

/** Where a stored value came from: enough to find the row, never the value of a large field. */
export interface StoredValueLocation {
  /** 'bills' */
  readonly table: string;
  /** 'hr-1-119' | 'senate_gov 119-2-00009' | 'hb-1001-2026 author:ocd-person/…' */
  readonly naturalKey: string;
  /** "raw->'sponsors'->0" | 'role' */
  readonly column: string;
}

/**
 * A stored value the read model cannot type: a jsonb shape that fails its recorded-shape zod schema,
 * or a value outside a closed vocabulary. The build stops before any page is written. `problem`
 * names zod issue paths and codes (or the vocabulary miss), never a payload.
 */
export class WebStoredDataInvalidError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_STORED_DATA_INVALID
> {
  readonly location: StoredValueLocation;

  constructor(location: StoredValueLocation, problem: string, cause?: unknown) {
    super({
      code: WEB_ERROR_CODES.WEB_STORED_DATA_INVALID,
      message: `Stored ${location.table}.${location.column} of ${location.naturalKey} cannot be read: ${problem}`,
      ...(cause === undefined ? {} : { cause }),
      context: { ...location, problem },
    });
    this.location = Object.freeze({ ...location });
  }
}

/** A route key that cannot form a path, or two pages of one type on one path. */
export class WebRouteKeyInvalidError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_ROUTE_KEY_INVALID
> {
  readonly pageType: LinkablePageType;

  constructor(pageType: LinkablePageType, key: string, problem: string) {
    super({
      code: WEB_ERROR_CODES.WEB_ROUTE_KEY_INVALID,
      message: `Cannot route the ${pageType} page ${key}: ${problem}`,
      context: { pageType, key, problem },
    });
    this.pageType = pageType;
  }
}

/**
 * The site's snapshot read failed for a reason outside the read model (the database, the connection).
 * `cause` is the error raised inside the transaction, even when the rollback then failed too and the
 * driver reported that instead; `rollbackError` keeps the second one.
 */
export class WebSiteReadFailedError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_SITE_READ_FAILED
> {
  readonly rollbackError: unknown;

  constructor(cause: unknown, rollbackError?: unknown) {
    const reason =
      cause instanceof Error && cause.message.length > 0 ? cause.message : String(cause);
    super({
      code: WEB_ERROR_CODES.WEB_SITE_READ_FAILED,
      message: `Reading the site's pages failed: ${reason}${rollbackError === undefined ? '' : ' (and the rollback failed too)'}`,
      cause,
      context: { rollbackFailed: rollbackError !== undefined },
    });
    this.rollbackError = rollbackError;
  }
}

/** `just web-enumeration`: a page type's count differs from its table's (the enumeration AC fails). */
export class WebEnumerationMismatchError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_ENUMERATION_MISMATCH
> {
  constructor(pageTypes: readonly string[]) {
    super({
      code: WEB_ERROR_CODES.WEB_ENUMERATION_MISMATCH,
      message: `page counts differ from table counts for: ${pageTypes.join(', ')}`,
      context: { pageTypes },
    });
  }
}

/**
 * A summary candidate reached the bill page that is not official text for the bill's level: a
 * generated generator (llm, human), a model or prompt version set, not current, or crs on an Indiana
 * bill / lsa on a federal one (M2-07 §4.4). The read model should have excluded it, so the build
 * stops rather than render it. Names the bill and the provenance, never the body.
 */
export class WebUnofficialSummaryError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_UNOFFICIAL_SUMMARY
> {
  readonly billPath: string;
  readonly generator: string;

  constructor(billPath: string, generator: string, problem: string) {
    super({
      code: WEB_ERROR_CODES.WEB_UNOFFICIAL_SUMMARY,
      message: `Refusing to render the ${generator} summary on ${billPath}: ${problem}. Only official text (crs for federal bills, lsa for Indiana bills) may appear on a bill page.`,
      context: { billPath, generator, problem },
    });
    this.billPath = billPath;
    this.generator = generator;
  }
}

/** A bill has more than one current LSA digest (M2-11 keeps at most one per bill). */
export class WebSummaryInvariantError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_SUMMARY_INVARIANT
> {
  readonly billPath: string;

  constructor(billPath: string, problem: string) {
    super({
      code: WEB_ERROR_CODES.WEB_SUMMARY_INVARIANT,
      message: `The official summaries of ${billPath} break an invariant: ${problem}`,
      context: { billPath, problem },
    });
    this.billPath = billPath;
  }
}

/** A bill type outside the page's closed vocabulary for its level (our own ingest mappers close it). */
export class WebUnknownBillTypeError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_UNKNOWN_BILL_TYPE
> {
  readonly level: string;
  readonly billType: string;

  constructor(level: string, billType: string, slug: string) {
    super({
      code: WEB_ERROR_CODES.WEB_UNKNOWN_BILL_TYPE,
      message: `The ${level} bill ${slug} has the bill type ${JSON.stringify(billType)}, which the bill page has no name for. Add it to bill-vocabulary.ts.`,
      context: { level, billType, slug },
    });
    this.level = level;
    this.billType = billType;
  }
}

/**
 * `just marketing` cannot render the copy kit in docs/marketing (M2-28): figures.json is unreadable or
 * off schema, a template uses unsupported Markdown or an unknown token or source, the kit is not
 * ready to publish, or the command line is wrong. Nothing is written.
 */
export class MarketingKitInvalidError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_MARKETING_KIT_INVALID
> {
  readonly problems: readonly string[];

  constructor(problems: readonly string[], cause?: unknown) {
    super({
      code: WEB_ERROR_CODES.WEB_MARKETING_KIT_INVALID,
      message: [
        'The marketing kit cannot be rendered; nothing was written:',
        ...problems.map((problem) => `  - ${problem}`),
      ].join('\n'),
      ...(cause === undefined ? {} : { cause }),
      context: { problems },
    });
    this.problems = Object.freeze([...problems]);
  }
}

/**
 * Text that cannot be drawn on a card image or icon: a character the site font lacks (it would show as
 * an empty box) or a label wider than the card. The build stops. The text is a label or the site's host.
 */
export class ShareImageTextError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_SHARE_IMAGE_TEXT_INVALID
> {
  readonly text: string;

  constructor(text: string, problem: string) {
    super({
      code: WEB_ERROR_CODES.WEB_SHARE_IMAGE_TEXT_INVALID,
      message: `Cannot draw ${JSON.stringify(text)} on a share image: ${problem}.`,
      context: { text, problem },
    });
    this.text = text;
  }
}

/** The site font file is missing, unreadable, or a collection, so no card image can be drawn. */
export class ShareImageFontError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_SHARE_IMAGE_FONT_UNREADABLE
> {
  constructor(fontSpecifier: string, problem: string, cause?: unknown) {
    super({
      code: WEB_ERROR_CODES.WEB_SHARE_IMAGE_FONT_UNREADABLE,
      message: `Cannot use the font ${fontSpecifier} for share images: ${problem}. Run \`npm ci\`.`,
      ...(cause === undefined ? {} : { cause }),
      context: { fontSpecifier, problem },
    });
  }
}
