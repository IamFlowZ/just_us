import type { Database } from '@just-us/db';
import type { Clock, HttpClient, Logger } from '@just-us/shared';
import {
  type CongressLegislatorsClient,
  createCongressLegislatorsClient,
} from '../../crosswalk/congress-legislators-client.js';
import { createSenateGovClient, type SenateGovClient } from './senate-gov-client.js';
import { createSenateVotesReader, type SenateVotesReader } from './senate-votes-reader.js';
import {
  createDatabaseSenateVotesWriter,
  createDryRunSenateVotesWriter,
  type SenateVotesWriter,
} from './senate-votes-writer.js';
import { ensureCongressSession, findCongressSessionId } from './support/congress-session.js';
import { loadLegislatorIdsByBioguide } from './support/federal-legislators.js';
import {
  createDryRunIngestRunStore,
  createIngestRunStore,
  type IngestRunStore,
} from './support/ingest-run-store.js';

/** The session id a dry run uses for a Congress with no session row yet (nothing is written under it). */
export const DRY_RUN_SESSION_ID = '00000000-0000-0000-0000-000000000000' as const;

/** The federal reads the Senate step borrows (M1-04's FederalReader has the same method). */
export interface SenateFederalReader {
  readonly legislatorIdsByBioguide: () => Promise<ReadonlyMap<string, string>>;
}

/** The federal write the Senate step borrows (M1-04's FederalWriter has the same method). */
export interface SenateFederalWriter {
  /** The federal legislative_sessions row for a Congress, created if absent (dry run: never created). */
  readonly ensureCongressSession: (congress: number) => Promise<string>;
}

/** Everything the Senate step and the crosswalk use; tests assemble their own. */
export interface SenateVotesDependencies {
  readonly senateGov: SenateGovClient;
  readonly congressLegislators: CongressLegislatorsClient;
  readonly federalReader: SenateFederalReader;
  readonly federalWriter: SenateFederalWriter;
  readonly reader: SenateVotesReader;
  /** Database or dry-run. */
  readonly writer: SenateVotesWriter;
  /** Database or dry-run. */
  readonly runs: IngestRunStore;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** The inputs of {@link createSenateVotesDependencies}. */
export interface SenateVotesContext {
  readonly db: Database;
  /** The process's one shared client (per-host limits live in it). */
  readonly http: HttpClient;
  readonly logger: Logger;
  readonly clock: Clock;
}

/** Wires the clients, reader, writer and run store over one database and one HTTP client. */
export function createSenateVotesDependencies(
  context: SenateVotesContext,
  options: { readonly dryRun: boolean },
): SenateVotesDependencies {
  const { db, http, logger, clock } = context;
  return {
    senateGov: createSenateGovClient(http),
    congressLegislators: createCongressLegislatorsClient(http),
    federalReader: { legislatorIdsByBioguide: () => loadLegislatorIdsByBioguide(db) },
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
  };
}
