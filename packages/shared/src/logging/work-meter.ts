/**
 * A work meter: an optional observer that the redaction safety net tells how much work it did, in
 * operations rather than milliseconds. The safety net runs inside the synchronous log hook on lines
 * of up to a quarter mebibyte, so its cost must stay linear in the input; counting the operations
 * that bound that cost lets tests assert linearity on any machine under any load (M2-20), where a
 * wall-clock budget failed whenever the machine was busy.
 *
 * Counting never changes what is computed. Production passes nothing and gets
 * {@link NO_WORK_METER}, whose `count` does nothing; each counted site reports a whole batch at once
 * (a run of code units, a pattern pass over a string), so metering adds no work per character.
 */

/**
 * What is counted. Each is an operation whose total bounds the work of a redaction:
 * - `normalisation-round`: one decoding round over a string (at most two per string);
 * - `normalisation-code-unit`: a code unit written to a normalised view, with its source span;
 * - `normalisation-sequence`: an escape sequence the decoding round visited;
 * - `pattern-pass`: one run of the street-address pattern over a string (the original or a view);
 * - `pattern-pass-code-unit`: the code units that pattern pass was given to scan;
 * - `record-value`: a value of a log record visited by the redactor (strings, keys' values, nested
 *   objects and arrays, scalars);
 * - `duplicate-key-probe`: a numbered spelling (`key (n)`) tried for a key that scrubbed to the
 *   same text as an earlier one.
 */
export const WORK_OPERATIONS = [
  'normalisation-round',
  'normalisation-code-unit',
  'normalisation-sequence',
  'pattern-pass',
  'pattern-pass-code-unit',
  'record-value',
  'duplicate-key-probe',
] as const;

export type WorkOperation = (typeof WORK_OPERATIONS)[number];

/** Told about work as it happens. `amount` is a non-negative whole number of operations. */
export interface WorkMeter {
  readonly count: (operation: WorkOperation, amount: number) => void;
}

/** The default: counts nothing. */
export const NO_WORK_METER: WorkMeter = { count: () => undefined };

/** Totals per operation; every operation is present, zero when it never happened. */
export type WorkTotals = Readonly<Record<WorkOperation, number>>;

/** A meter that keeps totals, and a way to read them. */
export interface WorkTally {
  readonly meter: WorkMeter;
  /** A snapshot of the totals so far. */
  readonly totals: () => WorkTotals;
}

/**
 * A meter that adds up every count, for tests and the `bench-logging` script. Its totals are the
 * only mutable state, closed over here and only ever read as snapshots.
 */
export function createWorkTally(): WorkTally {
  const totalsByOperation = new Map<WorkOperation, number>();
  return {
    meter: {
      count: (operation, amount) => {
        totalsByOperation.set(operation, (totalsByOperation.get(operation) ?? 0) + amount);
      },
    },
    totals: () => {
      const totalOf = (operation: WorkOperation): number => totalsByOperation.get(operation) ?? 0;
      return {
        'normalisation-round': totalOf('normalisation-round'),
        'normalisation-code-unit': totalOf('normalisation-code-unit'),
        'normalisation-sequence': totalOf('normalisation-sequence'),
        'pattern-pass': totalOf('pattern-pass'),
        'pattern-pass-code-unit': totalOf('pattern-pass-code-unit'),
        'record-value': totalOf('record-value'),
        'duplicate-key-probe': totalOf('duplicate-key-probe'),
      };
    },
  };
}
