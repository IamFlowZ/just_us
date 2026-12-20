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
