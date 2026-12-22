/**
 * Wiring of the Senate step and the identifier crosswalk over one database and the process's one
 * HTTP client, built on the shared survivors (M1-08): the common run store, the federal session
 * row, and bioguide resolution through `legislator_identifiers`.
 */
import type { Database } from '@just-us/db';
import {
  type Clock,
  createLoggingOperationalEventSink,
  createOperationalEventHook,
  type HttpClient,
  type Logger,
  type OperationalEventHook,
} from '@just-us/shared';
import { DRY_RUN_SESSION_ID } from '../../common/dry-run.js';
import {
  createDryRunIngestRunStore,
  createIngestRunStore,
  type IngestRunStore,
} from '../../common/ingest-run-store.js';
import { loadLegislatorIdsByIdentifier } from '../../common/legislator-resolution.js';
import {
  type CongressLegislatorsClient,
  createCongressLegislatorsClient,
} from '../../crosswalk/congress-legislators-client.js';
import { ensureCongressSession, findCongressSessionId } from '../congress-session.js';
import type { FederalReader } from '../store/federal-reader.js';
import type { FederalWriter } from '../store/federal-writer.js';
import { createSenateGovClient, type SenateGovClient } from './senate-gov-client.js';
import { createSenateVotesReader, type SenateVotesReader } from './senate-votes-reader.js';
import {
  createDatabaseSenateVotesWriter,
  createDryRunSenateVotesWriter,
  type SenateVotesWriter,
} from './senate-votes-writer.js';

/** Everything the Senate step and the crosswalk use; tests assemble their own. */
export interface SenateVotesDependencies {
  readonly senateGov: SenateGovClient;
  readonly congressLegislators: CongressLegislatorsClient;
  /** M1-04's read: bioguide id → legislator id, from `legislator_identifiers`. */
  readonly federalReader: Pick<FederalReader, 'legislatorIdsByBioguide'>;
  /** M1-04's write: the federal session row of a Congress (dry run: found, else the nil UUID). */
  readonly federalWriter: Pick<FederalWriter, 'ensureCongressSession'>;
  readonly reader: SenateVotesReader;
  /** Database or dry-run. */
  readonly writer: SenateVotesWriter;
  /** Database or dry-run (common/ingest-run-store.ts). */
  readonly runs: IngestRunStore;
  readonly clock: Clock;
  readonly logger: Logger;
  /** M1-12. Where invariant refusals are announced (menu-lost-votes, menu-unavailable). */
  readonly operationalEvents: OperationalEventHook;
  /**
   * M1-16: the federal run lock's signal (from `ingest federal`'s dependencies); each roll call and
   * each session checks it, so a run that lost its lock stops writing at the next item.
   */
  readonly lockLost?: AbortSignal | undefined;
}

/** The inputs of {@link createSenateVotesDependencies}. */
export interface SenateVotesContext {
  readonly db: Database;
  /** The process's one shared client (per-host limits live in it). */
  readonly http: HttpClient;
  readonly logger: Logger;
  readonly clock: Clock;
  /** M1-12. Default: a hook with one logging sink over `logger`, stamped by `clock`. */
  readonly operationalEvents?: OperationalEventHook | undefined;
  /** M1-16: the federal run lock's signal; undefined without a lock (a dry run, tests). */
  readonly lockLost?: AbortSignal | undefined;
}

/**
 * Wires the clients, reader, writer and run store over one database and one HTTP client. A dry run
 * writes nothing: the writer and the run store answer without writing, and the session row is
 * looked up, never created (the nil UUID stands in for a Congress without one).
 */
export function createSenateVotesDependencies(
  context: SenateVotesContext,
  options: { readonly dryRun: boolean },
): SenateVotesDependencies {
  const { db, http, logger, clock } = context;
  return {
    senateGov: createSenateGovClient(http),
    congressLegislators: createCongressLegislatorsClient(http),
    federalReader: { legislatorIdsByBioguide: () => loadLegislatorIdsByIdentifier(db, 'bioguide') },
    federalWriter: {
      ensureCongressSession: options.dryRun
        ? async (congress) => (await findCongressSessionId(db, congress)) ?? DRY_RUN_SESSION_ID
        : (congress) => ensureCongressSession(db, congress),
    },
    reader: createSenateVotesReader(db),
    writer: options.dryRun ? createDryRunSenateVotesWriter() : createDatabaseSenateVotesWriter(db),
    runs: options.dryRun ? createDryRunIngestRunStore(db) : createIngestRunStore(db, clock),
    clock,
    logger,
    operationalEvents:
      context.operationalEvents ??
      createOperationalEventHook({ clock, sinks: [createLoggingOperationalEventSink(logger)] }),
    lockLost: context.lockLost,
  };
}
