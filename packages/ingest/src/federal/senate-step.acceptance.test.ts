/**
 * Acceptance tests for the Senate seam's default stub (part of category 3: "the default stub logs
 * 'not wired' and yields no reports"). The throwing-injected-step half of that acceptance criterion
 * needs the full `runFederalIngest` orchestration under a real advisory lock, and is covered in
 * run-federal-ingest.acceptance.integration.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { FederalIngestOptions } from './federal-options.js';
import {
  EMPTY_STEP_OUTCOME,
  type FederalVotesContext,
  notWiredSenateVotesStep,
  SENATE_VOTES_NOT_WIRED_MESSAGE,
} from './senate-step.js';
import { captureLogger } from './testing/federal-harness.js';

function options(overrides: Partial<FederalIngestOptions> = {}): FederalIngestOptions {
  return {
    congress: 119,
    explicitSince: undefined,
    only: 'votes',
    hydrationBudget: 0,
    dryRun: false,
    ...overrides,
  };
}

describe('notWiredSenateVotesStep', () => {
  it('yields zero reports (EMPTY_STEP_OUTCOME) and never throws', async () => {
    const { logger } = captureLogger();
    const context = {
      dependencies: { logger },
      options: options(),
    } as unknown as FederalVotesContext;
    await expect(notWiredSenateVotesStep(context)).resolves.toEqual(EMPTY_STEP_OUTCOME);
    await expect(notWiredSenateVotesStep(context)).resolves.toEqual({ reports: [] });
  });

  it('logs the documented "not wired" message, naming the congress', async () => {
    const { logger, lines } = captureLogger();
    const context = {
      dependencies: { logger },
      options: options({ congress: 119 }),
    } as unknown as FederalVotesContext;
    await notWiredSenateVotesStep(context);
    const warnings = lines().filter((line) => line['msg'] === SENATE_VOTES_NOT_WIRED_MESSAGE);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ congress: 119, level: 40 }); // pino: 40 = warn
  });
});
