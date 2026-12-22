/**
 * `@just-us/shared/testing`: helpers for tests in any package. Not part of the runtime API.
 */
export {
  assertWithinCalibratedLinearTime,
  CALIBRATED_TIME_FACTOR,
  CALIBRATED_TIME_FLOOR_MS,
  CALIBRATION_ROUNDS,
  type CalibratedTiming,
  CLEARLY_OVER_ALLOWANCE_MULTIPLE,
  LinearBoundExceededError,
  timeAgainstLinearCalibration,
} from './calibrated-linear-time.js';
export {
  createUnredactedLogger,
  type UnredactedLoggerOptions,
} from './create-unredacted-logger.js';
export {
  assertLinearScaling,
  CLEARLY_SUPERLINEAR_GROWTH,
  CLEARLY_SUPERLINEAR_ROUNDS,
  type CpuClock,
  LINEAR_SCALING_GROWTH_ALLOWANCE,
  type LinearScalingOptions,
  processCpuMs,
  SCALING_CPU_FLOOR_MS,
  SCALING_MAXIMUM_LARGE_REPETITIONS,
  SCALING_ROUNDS,
  SCALING_SAMPLE_TARGET_CPU_MS,
  type ScalingProbe,
  type ScalingTiming,
  timeLinearScaling,
} from './linear-scaling.js';
export {
  createSeededRandom,
  LCG_INCREMENT,
  LCG_MULTIPLIER,
  nextLcgState,
  type SeededRandom,
} from './seeded-random.js';
