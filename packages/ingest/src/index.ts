/**
 * The public surface of `@just-us/ingest` (M1-08 §3.7): what later milestones need and nothing
 * speculative. M5 schedules the three commands in-process and reads QA; M1-12's alerting hook reads
 * `SourceDataError`; M4 uses the motion-kind vocabulary. Nothing is re-exported from `cli.ts`: its
 * direct-run guard would fire inside any importer whose own entry file is a `cli.ts`.
 */
export { type FederalCommandOverrides, runFederalCommand } from './commands/federal.js';
export { runIndianaCommand } from './commands/indiana.js';
export {
  QA_EXIT_CODES,
  type QaCommandOverrides,
  type QaExitCode,
  runQaCommand,
} from './commands/qa.js';
export {
  INGEST_ERROR_CODES,
  IngestAlreadyRunningError,
  type IngestErrorCode,
  NoTrackedMembersError,
  SourceDataError,
  SourceUnavailableError,
} from './common/errors.js';
export { MOTION_KINDS, type MotionKind } from './common/motion-kind.js';
export {
  EXIT_CODES as FEDERAL_EXIT_CODES,
  type ExitCode as FederalExitCode,
} from './federal/run-federal-ingest.js';
export { EXIT_CODES as INDIANA_EXIT_CODES, type IndianaExitCode } from './indiana/constants.js';
export { collectQaReport, type QaDependencies } from './qa/collect-qa-report.js';
export { evaluateQaChecks } from './qa/evaluate-qa-checks.js';
export {
  QA_CHECK_IDS,
  QA_REPORT_SCHEMA_VERSION,
  type QaCheck,
  type QaCheckId,
  type QaCheckStatus,
  type QaReport,
} from './qa/qa-report.js';
export { renderQaReport } from './qa/render-qa-report.js';
