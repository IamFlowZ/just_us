/** Wires the federal clients, reader, writer and run store for one process. */
import type { Database } from '@just-us/db';
import type { Clock, HttpClient, Logger, Secret } from '@just-us/shared';
import { createDryRunIngestRunStore, createIngestRunStore } from '../common/ingest-run-store.js';
import { createCongressGovClient } from './congress-gov/congress-gov-client.js';
import { createHouseClerkClient } from './house-clerk/house-clerk-client.js';
import type { FederalDependencies } from './steps/step-runner.js';
import { createDryRunFederalWriter } from './store/dry-run-writer.js';
import { createFederalReader } from './store/federal-reader.js';
import { createDatabaseFederalWriter } from './store/federal-writer.js';

/** Inputs of {@link createFederalDependencies}. */
export interface FederalDependencyInputs {
  readonly db: Database;
  /** The process's single HTTP client. */
  readonly http: HttpClient;
  readonly apiKey: Secret<'CONGRESS_API_KEY'>;
  readonly clock: Clock;
  readonly logger: Logger;
  /** A dry run reads the database but writes neither data nor `ingest_runs`. */
  readonly dryRun: boolean;
  /** Congress.gov page size (tests use small pages). */
  readonly pageSize?: number | undefined;
}

/** The dependencies the federal steps run on. */
export function createFederalDependencies(inputs: FederalDependencyInputs): FederalDependencies {
  return Object.freeze({
    congressGov: createCongressGovClient({
      http: inputs.http,
      apiKey: inputs.apiKey,
      pageSize: inputs.pageSize,
    }),
    houseClerk: createHouseClerkClient(inputs.http),
    reader: createFederalReader(inputs.db),
    writer: inputs.dryRun
      ? createDryRunFederalWriter(inputs.db)
      : createDatabaseFederalWriter(inputs.db),
    runs: inputs.dryRun
      ? createDryRunIngestRunStore(inputs.db)
      : createIngestRunStore(inputs.db, inputs.clock),
    clock: inputs.clock,
    logger: inputs.logger,
  });
}
