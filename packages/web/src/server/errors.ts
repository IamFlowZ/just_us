/**
 * Stable codes and classes for the errors `@just-us/web` throws. Prefixed `WEB_` so codes stay
 * globally unique and greppable.
 */
import { JustUsError } from '@just-us/shared';
import { describeSiteOriginProblem } from './site-origin.js';

export const WEB_ERROR_CODES = {
  WEB_DATABASE_ROLE_NOT_READ_ONLY: 'WEB_DATABASE_ROLE_NOT_READ_ONLY',
  WEB_DATABASE_UNAVAILABLE: 'WEB_DATABASE_UNAVAILABLE',
  WEB_PAGE_UNCLASSIFIED: 'WEB_PAGE_UNCLASSIFIED',
  WEB_ROLE_SCRIPT_INVALID_URL: 'WEB_ROLE_SCRIPT_INVALID_URL',
  WEB_SITE_ORIGIN_INVALID: 'WEB_SITE_ORIGIN_INVALID',
  WEB_RELEASE_MANIFEST_INVALID: 'WEB_RELEASE_MANIFEST_INVALID',
  WEB_RELEASE_SANITY_FAILED: 'WEB_RELEASE_SANITY_FAILED',
  WEB_RELEASE_BUILD_FAILED: 'WEB_RELEASE_BUILD_FAILED',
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

/** `just web-role` cannot use WEB_DATABASE_URL (no user or password, or the owner's user). */
export class WebRoleScriptInvalidUrlError extends JustUsError<
  typeof WEB_ERROR_CODES.WEB_ROLE_SCRIPT_INVALID_URL
> {
  constructor(problem: string) {
    super({
      code: WEB_ERROR_CODES.WEB_ROLE_SCRIPT_INVALID_URL,
      message: `WEB_DATABASE_URL cannot be used for the web login role: ${problem}`,
      context: { problem },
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
