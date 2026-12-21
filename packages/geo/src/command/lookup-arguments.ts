/**
 * The `lookup` command line, parsed at the boundary: commander collects the words and flags, zod
 * checks them, and parseAddressInput wraps the address. Commander never prints: its messages can
 * quote argv (an address word), so they are replaced by fixed usage text.
 */
import { err, ok, type Result } from '@just-us/shared';
import { Command, CommanderError } from 'commander';
import { z } from 'zod';
import {
  type AddressInput,
  type InvalidAddressInput,
  parseAddressInput,
} from '../address-input.js';
import { MAX_RECENT_ACTIVITY_LIMIT } from '../lookup/recent-activity.js';

/** Recent sponsorships and recent votes shown per legislator (each) without `--limit`. */
export const DEFAULT_RECENT_ACTIVITY_LIMIT = 5;

/** Printed for --help (stdout) and after every usage problem (stderr). */
export const LOOKUP_USAGE =
  `Usage: just lookup [--json] [--limit <0-${MAX_RECENT_ACTIVITY_LIMIT}>] <address...>\n` +
  '  e.g. just lookup 200 W Washington St, Indianapolis, IN 46204';

/** A valid `lookup` invocation. */
export interface LookupArguments {
  readonly address: AddressInput;
  readonly json: boolean;
  /** 0..MAX_RECENT_ACTIVITY_LIMIT; 0 skips recent activity. */
  readonly limit: number;
}

/** What can be wrong with the flags themselves. */
export const LOOKUP_USAGE_REASONS = ['missing-address', 'unknown-option', 'invalid-limit'] as const;

/** One of {@link LOOKUP_USAGE_REASONS}. */
export type LookupUsageReason = (typeof LOOKUP_USAGE_REASONS)[number];

/** Why the command line did not yield {@link LookupArguments}. Never carries an argv fragment. */
export type LookupArgumentsProblem =
  /** -h/--help: LOOKUP_USAGE on stdout, exit 0. */
  | { readonly kind: 'help' }
  | { readonly kind: 'usage'; readonly reason: LookupUsageReason }
  | InvalidAddressInput;

/** Not z.coerce.number(), which turns '' into 0. */
const limitSchema = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.number().int().max(MAX_RECENT_ACTIVITY_LIMIT));

/** commander's opts() and args, checked rather than trusted. */
const commanderOptionsSchema = z.object({
  json: z.boolean().optional(),
  limit: z.string().optional(),
});
const addressWordsSchema = z.array(z.string()).min(1);

function discardOutput(): void {
  // Commander's own text can quote argv; LOOKUP_USAGE and our reasons replace it.
}

function buildLookupProgram(): Command {
  return new Command('lookup')
    .argument('<address...>')
    .option('--json')
    .option('--limit <n>')
    .exitOverride()
    .configureOutput({
      writeOut: discardOutput,
      writeErr: discardOutput,
      outputError: discardOutput,
    });
}

function usageProblem(reason: LookupUsageReason): LookupArgumentsProblem {
  return Object.freeze({ kind: 'usage', reason });
}

/**
 * CommanderError codes map as: helpDisplayed → help; missingArgument → missing-address;
 * unknownOption → unknown-option; optionMissingArgument / invalidArgument → invalid-limit. Any
 * other code is a programmer error and is rethrown.
 */
function problemForCommanderError(error: CommanderError): LookupArgumentsProblem {
  switch (error.code) {
    case 'commander.helpDisplayed':
      return Object.freeze({ kind: 'help' });
    case 'commander.missingArgument':
      return usageProblem('missing-address');
    case 'commander.unknownOption':
      return usageProblem('unknown-option');
    case 'commander.optionMissingArgument':
    case 'commander.invalidArgument':
      return usageProblem('invalid-limit');
    default:
      throw error;
  }
}

/**
 * Parses `argv` (the words after the script name). Flags may come before or after the address.
 * The variadic `<address...>` is joined with single spaces, because `just` re-splits a quoted
 * address; `--` ends option parsing for an address word that starts with a dash.
 */
export function parseLookupArguments(
  argv: ReadonlyArray<string>,
): Result<LookupArguments, LookupArgumentsProblem> {
  const program = buildLookupProgram();
  try {
    program.parse([...argv], { from: 'user' });
  } catch (error) {
    if (error instanceof CommanderError) {
      return err(problemForCommanderError(error));
    }
    throw error;
  }
  const options = commanderOptionsSchema.parse(program.opts());
  const words = addressWordsSchema.parse(program.args);

  let limit = DEFAULT_RECENT_ACTIVITY_LIMIT;
  if (options.limit !== undefined) {
    const parsedLimit = limitSchema.safeParse(options.limit);
    if (!parsedLimit.success) {
      return err(usageProblem('invalid-limit'));
    }
    limit = parsedLimit.data;
  }

  const address = parseAddressInput(words.join(' '));
  if (!address.ok) {
    return err(address.error);
  }
  return ok(Object.freeze({ address: address.value, json: options.json === true, limit }));
}
