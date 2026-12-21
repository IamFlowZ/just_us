/**
 * `just lookup` as a function: address → report on stdout, one log line on stderr, an exit code.
 * Catches everything, so the CLI wiring stays trivial. Logs carry the outcome, the benchmark, district
 * codes and counts only: never the address, the matched address, the matched point, or anything
 * derived from them (no hash, no request id).
 */
import type { DatabaseExecutor } from '@just-us/db';
import {
  type Clock,
  type HttpClient,
  isJustUsError,
  type Logger,
  scrubStreetAddresses,
} from '@just-us/shared';
import type { ResolutionMiss } from '../districts/resolve-districts.js';
import { LookupInterruptedError, type LookupInterruptionPhase } from '../errors.js';
import {
  isRosterComplete,
  type LegislatorLookup,
  listCurrentLegislators,
  listRepresentations,
} from '../lookup/assemble-legislator-lookup.js';
import { type AddressLookup, lookupLegislatorsForAddress } from '../lookup/lookup-legislators.js';
import { listRecentSponsorships, listRecentVotePositions } from '../lookup/recent-activity.js';
import type { LookupArguments } from './lookup-arguments.js';
import {
  exitCodeForError,
  exitCodeForMiss,
  LOOKUP_EXIT_CODES,
  type LookupExitCode,
} from './lookup-exit-codes.js';
import {
  type LegislatorActivity,
  renderLookupReportJson,
  renderLookupReportText,
  renderMissJson,
  renderMissText,
  renderRosterWarnings,
} from './render-lookup-report.js';

/** What the command needs; cli.ts wires the real ones, tests inject fakes. */
export interface LookupCommandDependencies {
  readonly http: HttpClient;
  readonly db: DatabaseExecutor;
  readonly clock: Pick<Clock, 'now'>;
  readonly logger: Logger;
  /** process.stdout.write in cli.ts (console.log is a lint error). */
  readonly writeStdout: (text: string) => void;
  readonly writeStderr: (text: string) => void;
}

/** The message of every per-run log line. */
export const LOOKUP_FINISHED_MESSAGE = 'address lookup finished';
/** The message of the log line for a thrown error. */
export const LOOKUP_FAILED_MESSAGE = 'address lookup failed';

/**
 * Log fields for a miss: its kind as the outcome, plus its own log-safe fields (`benchmark`, or
 * `benchmarksTried` for a no-match: values from GEOCODER_BENCHMARKS only, never a location).
 */
function missLogFields(miss: ResolutionMiss): Readonly<Record<string, unknown>> {
  const { kind, ...fields } = miss;
  return { outcome: kind, ...fields };
}

/** Log fields for a resolution: the outcome, which benchmark matched (AC 6's signal), codes and counts. */
function resolvedLogFields(lookup: AddressLookup): Readonly<Record<string, unknown>> {
  return {
    outcome: 'resolved',
    benchmark: lookup.resolution.benchmark,
    districtCodes: listRepresentations(lookup.legislators).map(({ district }) => district.code),
    congressNumber: lookup.resolution.districts.mapVintage.congressNumber,
    legislatorCount: listCurrentLegislators(lookup.legislators).length,
    rosterComplete: isRosterComplete(lookup.legislators),
  };
}

/**
 * Recent sponsorships and votes for each current legislator (normally five), concurrently within
 * the pool. limit 0 skips both queries and yields an empty map.
 */
async function loadRecentActivity(
  db: DatabaseExecutor,
  legislators: LegislatorLookup,
  limit: number,
): Promise<ReadonlyMap<string, LegislatorActivity>> {
  if (limit === 0) {
    return new Map();
  }
  const legislatorIds = [
    ...new Set(listCurrentLegislators(legislators).map(({ legislatorId }) => legislatorId)),
  ];
  const entries = await Promise.all(
    legislatorIds.map(async (legislatorId): Promise<[string, LegislatorActivity]> => {
      const [sponsorships, votePositions] = await Promise.all([
        listRecentSponsorships(db, legislatorId, limit),
        listRecentVotePositions(db, legislatorId, limit),
      ]);
      return [legislatorId, { sponsorships, votePositions }];
    }),
  );
  return new Map(entries);
}

/**
 * Throws LookupInterruptedError when `signal` is aborted; otherwise returns. The abort reaches the
 * Census call itself as HTTP_ABORTED; once the Census has answered, the database reads run to
 * completion (a pg query is not cancelled), and these checks stop the run before any output.
 */
function throwIfInterrupted(signal: AbortSignal | undefined, phase: LookupInterruptionPhase): void {
  if (signal?.aborted === true) {
    throw new LookupInterruptedError(phase);
  }
}

/** One short stderr line for a thrown error; address-free by construction, scrubbed as a net. */
function renderFailureText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const [firstLine = ''] = message.split('\n');
  const code = isJustUsError(error) ? ` (${error.code})` : '';
  return `lookup failed${code}: ${scrubStreetAddresses(firstLine)}\n`;
}

/**
 * Runs one lookup. A miss becomes its exit code (3–7) with its paragraph on stderr, or its JSON
 * on stdout under --json. A thrown error is logged once as `err`, gets one short stderr line, and
 * maps through exitCodeForError. Exactly one log line per run at info (or error), never an address.
 * An abort of `signal` observed after the Census answered writes nothing to stdout and exits 130
 * (GEO_LOOKUP_INTERRUPTED), like an abort during the Census call (HTTP_ABORTED).
 */
export async function runLookupCommand(
  dependencies: LookupCommandDependencies,
  args: LookupArguments,
  signal?: AbortSignal,
): Promise<LookupExitCode> {
  const { clock, db, logger, writeStdout, writeStderr } = dependencies;
  const startedAt = clock.now();
  const durationMs = (): number => clock.now() - startedAt;
  try {
    const outcome = await lookupLegislatorsForAddress(
      { http: dependencies.http, db, clock },
      args.address,
      { signal },
    );
    // Covers the miss and the resolved path: a no-match followed by Ctrl-C prints no guidance.
    throwIfInterrupted(signal, 'after-legislator-lookup');
    if (!outcome.ok) {
      const miss = outcome.error;
      if (args.json) {
        writeStdout(renderMissJson(miss));
      } else {
        writeStderr(renderMissText(miss));
      }
      logger.info({ ...missLogFields(miss), durationMs: durationMs() }, LOOKUP_FINISHED_MESSAGE);
      return exitCodeForMiss(miss);
    }
    const lookup = outcome.value;
    const activityByLegislatorId = await loadRecentActivity(db, lookup.legislators, args.limit);
    throwIfInterrupted(signal, 'after-recent-activity');
    const report = { lookup, activityByLegislatorId };
    writeStdout(args.json ? renderLookupReportJson(report) : renderLookupReportText(report));
    for (const warning of renderRosterWarnings(lookup.legislators)) {
      writeStderr(`${warning}\n`);
    }
    logger.info(
      { ...resolvedLogFields(lookup), durationMs: durationMs() },
      LOOKUP_FINISHED_MESSAGE,
    );
    return LOOKUP_EXIT_CODES.resolved;
  } catch (error) {
    logger.error(
      { outcome: 'failed', err: error, durationMs: durationMs() },
      LOOKUP_FAILED_MESSAGE,
    );
    writeStderr(renderFailureText(error));
    return exitCodeForError(error);
  }
}
