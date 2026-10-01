/** Wires federal dependencies over replayed fixtures and a test database, with captured logs. */
import type { Database } from '@just-us/db';
import { createLogger, type Logger } from '@just-us/shared';
import { createFederalDependencies } from '../create-federal-dependencies.js';
import type { FederalIngestOptions } from '../federal-options.js';
import type { FederalDependencies } from '../steps/step-runner.js';
import {
  createReplayHttpClient,
  FROZEN_CLOCK,
  type ReplayHttp,
  TEST_API_KEY,
} from './federal-fixtures.js';

/** A logger whose JSON lines are kept for assertions. */
export function captureLogger(): {
  readonly logger: Logger;
  readonly lines: () => readonly Record<string, unknown>[];
} {
  const raw: string[] = [];
  const logger = createLogger({
    level: 'debug',
    destination: { write: (line: string) => raw.push(line) },
  });
  return {
    logger,
    lines: () =>
      raw
        .flatMap((line) => line.split('\n'))
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

/** Dependencies over the test database and replayed fixtures. */
export interface FederalHarness {
  readonly deps: FederalDependencies;
  readonly replay: ReplayHttp;
  readonly logs: () => readonly Record<string, unknown>[];
}

/** Creates a harness; `faults` answer chosen hrefs with an error status. */
export function createFederalHarness(
  db: Database,
  options: {
    readonly faults?: ReadonlyMap<string, number>;
    readonly dryRun?: boolean;
    readonly pageSize?: number;
  } = {},
): FederalHarness {
  const replay = createReplayHttpClient({ faults: options.faults });
  const captured = captureLogger();
  const deps = createFederalDependencies({
    db,
    http: replay.http,
    apiKey: TEST_API_KEY,
    clock: FROZEN_CLOCK,
    logger: captured.logger,
    dryRun: options.dryRun ?? false,
    pageSize: options.pageSize,
  });
  return { deps, replay, logs: captured.lines };
}

/** Options as `parseFederalOptions` would produce them (congress 119, no hydration). */
export function federalOptions(
  overrides: Partial<FederalIngestOptions> = {},
): FederalIngestOptions {
  return {
    congress: 119,
    explicitSince: undefined,
    only: undefined,
    hydrationBudget: 0,
    dryRun: false,
    ...overrides,
  };
}
