/**
 * Test support: runs `runIndianaIngest` against the test database with a replaying (or fake)
 * Open States client, the request meter wired to the budget hook exactly as the CLI wires it.
 */
import { readFile } from 'node:fs/promises';
import type { Database, DatabaseHandle } from '@just-us/db';
import { createLogger, type DailyBudgetPersistence, type Logger } from '@just-us/shared';
import { recordIngestRunApiRequests } from '../../common/ingest-run-requests.js';
import type { OpenStatesClient } from '../client/open-states-client.js';
import { planDailyBudget } from '../command/daily-budget.js';
import { validateIndianaIngestFlags } from '../command/indiana-options.js';
import type { IndianaIngestReport } from '../command/indiana-report.js';
import type { IndianaIngestDependencies } from '../command/ingest-context.js';
import { createRequestMeter, type RequestMeter } from '../command/request-meter.js';
import { runIndianaIngest, runLockedIndianaIngest } from '../command/run-indiana-ingest.js';
import type { FakeOpenStatesMeter } from './fake-open-states.js';
import { createReplayingOpenStates, type ReplayingOpenStates } from './recorded-fixtures.js';

/** A silent logger for tests. */
export const SILENT_LOGGER = createLogger({
  level: 'silent',
  destination: { write: () => undefined },
});

/** Options of one harnessed run. */
export interface HarnessRunOptions {
  readonly now: string;
  readonly flags: Readonly<Record<string, unknown>>;
  readonly usedBeforeRun?: number;
  readonly dailyBudget?: number;
  readonly minimumRosterSize?: number;
  /** Replaces the replaying client (e.g. a fake serving chosen pages). */
  readonly openStates?: (meter: FakeOpenStatesMeter) => OpenStatesClient;
  /** Default: silent. Tests that assert on log lines pass a capturing logger. */
  readonly logger?: Logger;
  /** When given, runs as the CLI does: under the run-level advisory lock (M1-09 R1). */
  readonly pool?: DatabaseHandle['pool'];
  /** M1-16: a stand-in for the run lock's signal, for the unlocked core (ignored with `pool`). */
  readonly lockLost?: AbortSignal;
}

/** A finished run with what the test may inspect. */
export interface HarnessRun {
  readonly report: IndianaIngestReport;
  readonly replay: ReplayingOpenStates;
  readonly meter: RequestMeter;
}

/** Runs the command's core the way the CLI does, against `db`. */
export async function runHarnessedIngest(
  db: Database,
  options: HarnessRunOptions,
): Promise<HarnessRun> {
  const flags = validateIndianaIngestFlags(options.flags);
  if (!flags.ok) {
    throw flags.error;
  }
  const now = Date.parse(options.now);
  const clock = { now: () => now };
  const meter = createRequestMeter(
    (runId, requests) => recordIngestRunApiRequests(db, runId, requests),
    clock,
  );
  const persistence: DailyBudgetPersistence = {
    consumedToday: options.usedBeforeRun ?? 0,
    onConsumed: meter.onConsumed,
  };
  const replay = createReplayingOpenStates({
    budgetPersistence: persistence,
    startAt: Date.parse(options.now),
    ...(options.dailyBudget === undefined ? {} : { dailyBudget: options.dailyBudget }),
  });
  const dependencies: IndianaIngestDependencies = {
    db,
    http: replay.http,
    openStates:
      options.openStates === undefined
        ? replay.openStates
        : options.openStates({ onConsumed: meter.onConsumed, clock }),
    budget: planDailyBudget(options.usedBeforeRun ?? 0, new Date(now), options.dailyBudget),
    requestMeter: meter,
    clock,
    logger: options.logger ?? SILENT_LOGGER,
    readLocalFile: async (path) => new Uint8Array(await readFile(path)),
    minimumRosterSize: options.minimumRosterSize,
  };
  const report =
    options.pool === undefined
      ? await runIndianaIngest(dependencies, flags.value, options.lockLost)
      : await runLockedIndianaIngest(options.pool, dependencies, flags.value);
  return { report, replay, meter };
}
