/** The global cap on lookups in flight: beyond it a visitor is told "busy" at once, not kept waiting. */

export interface ConcurrencyGate {
  /** Returns a release function, or undefined when `maxInFlight` lookups are already running. */
  readonly tryEnter: () => (() => void) | undefined;
  readonly inFlight: () => number;
}

/** A counter with an idempotent release per entry. */
export function createConcurrencyGate(maxInFlight: number): ConcurrencyGate {
  if (!Number.isInteger(maxInFlight) || maxInFlight < 1) {
    throw new RangeError(
      `createConcurrencyGate: maxInFlight must be an integer >= 1, got ${maxInFlight}`,
    );
  }
  // The gate's one piece of mutable state, at the edge by design (§6).
  let inFlight = 0;
  return Object.freeze({
    tryEnter: (): (() => void) | undefined => {
      if (inFlight >= maxInFlight) {
        return undefined;
      }
      inFlight += 1;
      let released = false;
      return (): void => {
        if (!released) {
          released = true;
          inFlight -= 1;
        }
      };
    },
    inFlight: (): number => inFlight,
  });
}
