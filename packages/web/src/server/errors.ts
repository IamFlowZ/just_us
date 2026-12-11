/**
 * Stable codes and classes for the errors `@just-us/web` throws. Prefixed `WEB_` so codes stay
 * globally unique and greppable.
 */
import { JustUsError } from '@just-us/shared';

export const WEB_ERROR_CODES = {
  WEB_DATABASE_ROLE_NOT_READ_ONLY: 'WEB_DATABASE_ROLE_NOT_READ_ONLY',
  WEB_DATABASE_UNAVAILABLE: 'WEB_DATABASE_UNAVAILABLE',
  WEB_PAGE_UNCLASSIFIED: 'WEB_PAGE_UNCLASSIFIED',
  WEB_ROLE_SCRIPT_INVALID_URL: 'WEB_ROLE_SCRIPT_INVALID_URL',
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
