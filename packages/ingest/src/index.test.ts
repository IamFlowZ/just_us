import { describe, expect, it } from 'vitest';

describe('@just-us/ingest public surface', () => {
  it('exports what later milestones need (§3.7), and every export resolves', async () => {
    const surface = await import('./index.js');
    expect(Object.keys(surface).toSorted()).toEqual(
      [
        'FEDERAL_EXIT_CODES',
        'INDIANA_EXIT_CODES',
        'INGEST_ERROR_CODES',
        'IngestAlreadyRunningError',
        'MOTION_KINDS',
        'NoTrackedMembersError',
        'QA_CHECK_IDS',
        'QA_EXIT_CODES',
        'QA_REPORT_SCHEMA_VERSION',
        'SourceDataError',
        'SourceUnavailableError',
        'collectQaReport',
        'evaluateQaChecks',
        'renderQaReport',
        'runFederalCommand',
        'runIndianaCommand',
        'runQaCommand',
      ].toSorted(),
    );
    for (const [name, value] of Object.entries(surface)) {
      expect(value, name).toBeDefined();
    }
    expect(surface.FEDERAL_EXIT_CODES).toEqual({
      ok: 0,
      stepFailed: 1,
      invalidUsage: 2,
      completedWithItemFailures: 3,
    });
    expect(surface.INDIANA_EXIT_CODES).toEqual({ success: 0, failure: 1, retryLater: 75 });
    expect(surface.QA_EXIT_CODES).toEqual({ ok: 0, failure: 1, invalidUsage: 2, checksFailed: 3 });
    expect(surface.MOTION_KINDS).toEqual([
      'passage',
      'amendment',
      'cloture',
      'concurrence',
      'conference_report',
      'nomination',
      'procedural',
      'other',
    ]);
  });

  it('runs nothing on import, even when the importer is itself a cli.ts', async () => {
    const originalArgv = process.argv;
    const originalExitCode = process.exitCode;
    process.argv = [originalArgv[0] ?? 'node', '/srv/scheduler/cli.ts', 'qa'];
    try {
      await import('./index.js');
      expect(process.exitCode).toBe(originalExitCode);
    } finally {
      process.argv = originalArgv;
    }
  });
});
