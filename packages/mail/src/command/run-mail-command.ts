/** The three subscriber jobs behind `cli.ts`, with their side effects injected. Output is counts and fixed words. */
import type { Database } from '@just-us/db';
import { assertNever, type Clock, type Logger } from '@just-us/shared';
import { parseEmailAddress } from '../email-address.js';
import type { PostmarkApi } from '../postmark/postmark-api.js';
import { listReconcileFindings, reconcileSends } from '../sends/reconcile-sends.js';
import { deleteSubscriber } from '../subscribers/delete-subscriber.js';
import { purgeSubscribers } from '../subscribers/purge-subscribers.js';

export const MAIL_COMMANDS = ['sends-reconcile', 'subscriber-purge', 'subscriber-delete'] as const;
export type MailCommand = (typeof MAIL_COMMANDS)[number];

export const MAIL_EXIT_CODES = { ok: 0, failure: 1, usage: 2, findings: 3 } as const;
export type MailExitCode = (typeof MAIL_EXIT_CODES)[keyof typeof MAIL_EXIT_CODES];

export const MAIL_USAGE =
  'usage: sends-reconcile | subscriber-purge | subscriber-delete (no arguments; subscriber-delete reads the address from standard input)';

/**
 * One command word and nothing else. Null is a usage problem, which the caller reports without quoting
 * the words: one of them may be the address someone typed as an argument.
 */
export function parseMailCommand(argv: readonly string[]): MailCommand | null {
  const [word, ...rest] = argv;
  return rest.length > 0 ? null : (MAIL_COMMANDS.find((command) => command === word) ?? null);
}

export interface MailCommandDependencies {
  readonly db: Database;
  /** Null when POSTMARK_SERVER_TOKEN is unset: mail is off. */
  readonly api: PostmarkApi | null;
  /** POSTMARK_SEARCH_VERIFIED. */
  readonly isMessageSearchVerified: boolean;
  readonly clock: Pick<Clock, 'now'>;
  readonly logger: Logger;
  /** Prompts and reads one line. */
  readonly readAddressLine: (prompt: string) => Promise<string>;
  readonly writeLine: (line: string) => void;
}

async function runReconcile(deps: MailCommandDependencies): Promise<MailExitCode> {
  const { db, api, clock, logger, isMessageSearchVerified } = deps;
  if (api === null) {
    logger.info('mail is not configured; nothing to reconcile');
    return MAIL_EXIT_CODES.ok;
  }
  const report = await reconcileSends({ db, api, clock, isMessageSearchVerified });
  const findings = listReconcileFindings(report);
  if (findings.length > 0) {
    logger.warn({ ...report, findings }, 'sends reconciled with findings');
    return MAIL_EXIT_CODES.findings;
  }
  logger.info({ ...report }, 'sends reconciled');
  return MAIL_EXIT_CODES.ok;
}

async function runPurge(deps: MailCommandDependencies): Promise<MailExitCode> {
  const report = await purgeSubscribers(deps.db, new Date(deps.clock.now()));
  deps.logger.info({ ...report }, 'subscribers purged');
  return MAIL_EXIT_CODES.ok;
}

async function runDelete(deps: MailCommandDependencies): Promise<MailExitCode> {
  const email = parseEmailAddress(await deps.readAddressLine('Email address to delete: '));
  if (!email.ok) {
    deps.writeLine(`not an email address (${email.error}); nothing was deleted`);
    return MAIL_EXIT_CODES.usage;
  }
  const outcome = await deleteSubscriber(deps.db, email.value);
  deps.writeLine(outcome === 'deleted' ? 'deleted' : 'no such subscriber');
  return MAIL_EXIT_CODES.ok;
}

export function runMailCommand(
  command: MailCommand,
  deps: MailCommandDependencies,
): Promise<MailExitCode> {
  switch (command) {
    case 'sends-reconcile':
      return runReconcile(deps);
    case 'subscriber-purge':
      return runPurge(deps);
    case 'subscriber-delete':
      return runDelete(deps);
    default:
      return assertNever(command, 'Unhandled mail command');
  }
}
