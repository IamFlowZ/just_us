import { describe, expect, it } from 'vitest';
import { perSecond, type RateLimitPolicy } from './host-policy.js';
import { createRateLimiter } from './rate-limiter.js';
import { createVirtualClock, seededRandom } from './testing/virtual-clock.js';

/**
 * The M1-03 reviewer's randomised limiter harness (design M1-12 §8.2), committed with two new
 * properties: I5 (one probe after a pause) and I6 (an abandoned wait delays nobody). Every trial
 * is generated from its seed as plain data first, then played on a virtual clock, so a failure
 * names a trial that replays exactly.
 */

const TRIALS = 3_000;
const START = Date.parse('2026-10-03T12:00:00.000Z');
const RATES_PER_SECOND = [0.5, 1, 2, 10] as const;
const MAX_BURST = 4;
const MIN_EVENTS = 5;
const EVENT_COUNT_SPREAD = 40;
const ARRIVAL_WINDOW_MS = 20_000;
const ACQUIRE_SHARE = 0.7;
const ABORT_SHARE = 0.15;
const MAX_ABORT_DELAY_MS = 5_000;
const MAX_PAUSE_MS = 15_000;
/** Float slack in the conformance bounds (I2, I5). */
const BOUND_TOLERANCE = 1e-6;
/** How far a survivor may move when the trial is replayed without the callers that left (I6). */
const ABORT_TRANSPARENCY_TOLERANCE_MS = 1;
const MILLISECONDS_PER_SECOND = 1_000;
/** Generous: the 3,000 trials take about 4.5 s alone on the dev machine, longer under a parallel suite. */
const SIMULATION_TIMEOUT_MS = 120_000;

type SimulationEvent =
  | {
      readonly kind: 'acquire';
      readonly id: number;
      readonly at: number;
      /** null: the caller never aborts. */
      readonly abortAfterMs: number | null;
    }
  | { readonly kind: 'pause'; readonly at: number; readonly durationMs: number };

interface Trial {
  readonly index: number;
  readonly policy: RateLimitPolicy;
  readonly events: readonly SimulationEvent[];
  readonly flushBetweenTimers: boolean;
}

/** What happened to one caller. */
interface CallerOutcome {
  readonly id: number;
  /** Order of the `acquire` calls (same-instant arrivals in event order). */
  readonly arrivalOrder: number;
  readonly arrivedAt: number;
  /** null: no abort scheduled. */
  readonly abortAt: number | null;
  readonly departedAt: number | null;
  readonly rejectedAt: number | null;
  /** Whether the rejection was this caller's own abort reason. */
  readonly rejectedWithOwnReason: boolean;
}

interface PauseRequest {
  readonly setAt: number;
  readonly until: number;
}

interface TrialRun {
  readonly callers: readonly CallerOutcome[];
  readonly pauses: readonly PauseRequest[];
}

/** Burst 1–4; rate 0.5, 1, 2 or 10/s; 5–44 events over 20 s: 70 % acquires (15 % of them abort 0–5 s after arriving), 30 % pauses of 0–15 s. */
function generateTrial(index: number): Trial {
  const random = seededRandom(index + 1);
  const pick = (spread: number): number => Math.floor(random() * spread);
  const burst = 1 + pick(MAX_BURST);
  const tokensPerSecond = RATES_PER_SECOND[pick(RATES_PER_SECOND.length)] ?? 1;
  const eventCount = MIN_EVENTS + pick(EVENT_COUNT_SPREAD);
  const events: SimulationEvent[] = [];
  let nextId = 0;
  for (let event = 0; event < eventCount; event += 1) {
    const at = START + pick(ARRIVAL_WINDOW_MS);
    if (random() < ACQUIRE_SHARE) {
      const aborts = random() < ABORT_SHARE;
      events.push({
        kind: 'acquire',
        id: nextId,
        at,
        abortAfterMs: aborts ? pick(MAX_ABORT_DELAY_MS) : null,
      });
      nextId += 1;
    } else {
      events.push({ kind: 'pause', at, durationMs: pick(MAX_PAUSE_MS) });
    }
  }
  return {
    index,
    policy: perSecond(tokensPerSecond, burst),
    events,
    flushBetweenTimers: index % 2 === 0,
  };
}

/** Plays `trial` on a fresh virtual clock and limiter, leaving out the callers in `without`. */
async function playTrial(trial: Trial, without: ReadonlySet<number>): Promise<TrialRun> {
  const virtual = createVirtualClock(START);
  const limiter = createRateLimiter(trial.policy, virtual.clock);
  // The harness's own bookkeeping, filled as the virtual timeline plays out.
  const outcomes = new Map<number, CallerOutcome>();
  const pauses: PauseRequest[] = [];
  let arrivals = 0;
  const settle = (id: number, change: Partial<CallerOutcome>): void => {
    const outcome = outcomes.get(id);
    if (outcome === undefined) {
      throw new Error(`trial ${trial.index}: caller ${id} settled before it arrived`);
    }
    outcomes.set(id, { ...outcome, ...change });
  };

  for (const event of trial.events) {
    if (event.kind === 'pause') {
      virtual.at(event.at, () => {
        const setAt = virtual.clock.now();
        limiter.pauseUntil(setAt + event.durationMs);
        if (event.durationMs > 0) {
          pauses.push({ setAt, until: setAt + event.durationMs });
        }
      });
      continue;
    }
    if (without.has(event.id)) {
      continue;
    }
    const controller = new AbortController();
    const abortReason = new Error(`caller ${event.id} aborted`);
    virtual.at(event.at, () => {
      outcomes.set(event.id, {
        id: event.id,
        arrivalOrder: arrivals,
        arrivedAt: virtual.clock.now(),
        abortAt: event.abortAfterMs === null ? null : event.at + event.abortAfterMs,
        departedAt: null,
        rejectedAt: null,
        rejectedWithOwnReason: false,
      });
      arrivals += 1;
      limiter.acquire(event.abortAfterMs === null ? undefined : controller.signal).then(
        () => settle(event.id, { departedAt: virtual.clock.now() }),
        (reason: unknown) =>
          settle(event.id, {
            rejectedAt: virtual.clock.now(),
            rejectedWithOwnReason: reason === abortReason,
          }),
      );
    });
    if (event.abortAfterMs !== null) {
      virtual.at(event.at + event.abortAfterMs, () => controller.abort(abortReason));
    }
  }
  await virtual.run({ flushBetweenTimers: trial.flushBetweenTimers });
  return { callers: [...outcomes.values()], pauses };
}

function departuresOf(run: TrialRun): readonly number[] {
  return run.callers
    .flatMap((caller) => (caller.departedAt === null ? [] : [caller.departedAt]))
    .toSorted((left, right) => left - right);
}

function describeTrial(trial: Trial): string {
  return `trial ${trial.index} (rate ${trial.policy.tokensPerSecond}/s, burst ${trial.policy.burst}, flush ${trial.flushBetweenTimers})`;
}

/** I1 Termination: every caller settles; only an aborted caller is rejected, at its abort, and none departs after it. */
function terminationViolations(trial: Trial, run: TrialRun): readonly string[] {
  return run.callers.flatMap((caller) => {
    const label = `${describeTrial(trial)}: caller ${caller.id}`;
    if (caller.departedAt === null && caller.rejectedAt === null) {
      return [`${label} never left nor was rejected`];
    }
    if (caller.rejectedAt !== null) {
      if (caller.abortAt === null || !caller.rejectedWithOwnReason) {
        return [`${label} was rejected without aborting`];
      }
      return caller.rejectedAt === caller.abortAt
        ? []
        : [`${label} was rejected at ${caller.rejectedAt}, not at its abort ${caller.abortAt}`];
    }
    return caller.abortAt !== null &&
      caller.departedAt !== null &&
      caller.departedAt > caller.abortAt
      ? [`${label} departed at ${caller.departedAt} after aborting at ${caller.abortAt}`]
      : [];
  });
}

/** I2 Conformance: any window [t1, t2] between departures holds ≤ burst + rate·(t2 − t1). */
function conformanceViolations(trial: Trial, run: TrialRun): readonly string[] {
  const departures = departuresOf(run);
  const violations: string[] = [];
  for (let first = 0; first < departures.length; first += 1) {
    for (let last = first; last < departures.length; last += 1) {
      const from = departures[first] ?? 0;
      const to = departures[last] ?? 0;
      const allowed =
        trial.policy.burst +
        (trial.policy.tokensPerSecond * (to - from)) / MILLISECONDS_PER_SECOND +
        BOUND_TOLERANCE;
      if (last - first + 1 > allowed) {
        violations.push(
          `${describeTrial(trial)}: ${last - first + 1} departures in [${from - START}, ${to - START}] ms`,
        );
      }
    }
  }
  return violations;
}

/** I3 Pause hold: nobody departs strictly inside a pause. */
function pauseViolations(trial: Trial, run: TrialRun): readonly string[] {
  return run.callers.flatMap((caller) => {
    const departedAt = caller.departedAt;
    if (departedAt === null) {
      return [];
    }
    return run.pauses
      .filter((pause) => departedAt > pause.setAt && departedAt < pause.until)
      .map(
        (pause) =>
          `${describeTrial(trial)}: caller ${caller.id} departed at ${departedAt - START} inside the pause (${pause.setAt - START}, ${pause.until - START})`,
      );
  });
}

/** I4 FIFO: callers depart in arrival order; same-instant departures may tie. */
function fifoViolations(trial: Trial, run: TrialRun): readonly string[] {
  const departed = run.callers
    .filter((caller) => caller.departedAt !== null)
    .toSorted((left, right) => left.arrivalOrder - right.arrivalOrder);
  return departed.flatMap((caller, index) => {
    const next = departed[index + 1];
    if (next === undefined || caller.departedAt === null || next.departedAt === null) {
      return [];
    }
    return next.departedAt < caller.departedAt
      ? [`${describeTrial(trial)}: caller ${next.id} overtook caller ${caller.id}`]
      : [];
  });
}

/** The pauses merged into maximal intervals (overlapping or touching), in time order. */
function maximalPauseIntervals(pauses: readonly PauseRequest[]): readonly PauseRequest[] {
  const merged: PauseRequest[] = [];
  for (const pause of pauses.toSorted((left, right) => left.setAt - right.setAt)) {
    const last = merged.at(-1);
    if (last !== undefined && pause.setAt <= last.until) {
      merged[merged.length - 1] = { setAt: last.setAt, until: Math.max(last.until, pause.until) };
    } else {
      merged.push(pause);
    }
  }
  return merged;
}

/** I5 One probe: from the end E of a pause until the next one starts, [E, t] holds ≤ 1 + rate·(t − E). */
function probeViolations(trial: Trial, run: TrialRun): readonly string[] {
  const departures = departuresOf(run);
  const intervals = maximalPauseIntervals(run.pauses);
  return intervals.flatMap((interval, index) => {
    const pauseEnd = interval.until;
    const nextPauseStart = intervals[index + 1]?.setAt ?? Number.POSITIVE_INFINITY;
    const after = departures.filter((at) => at >= pauseEnd && at < nextPauseStart);
    return after.flatMap((at, position) => {
      const allowed =
        1 +
        (trial.policy.tokensPerSecond * (at - pauseEnd)) / MILLISECONDS_PER_SECOND +
        BOUND_TOLERANCE;
      return position + 1 > allowed
        ? [
            `${describeTrial(trial)}: ${position + 1} departures within ${at - pauseEnd} ms of the pause end ${pauseEnd - START}`,
          ]
        : [];
    });
  });
}

/** I6 Abort transparency: without the callers that left, every survivor departs at the same instant (± 1 ms). */
function transparencyViolations(trial: Trial, run: TrialRun, twin: TrialRun): readonly string[] {
  const twinById = new Map(twin.callers.map((caller) => [caller.id, caller]));
  return run.callers.flatMap((caller) => {
    if (caller.departedAt === null) {
      return [];
    }
    const twinDeparture = twinById.get(caller.id)?.departedAt ?? null;
    return twinDeparture !== null &&
      Math.abs(twinDeparture - caller.departedAt) <= ABORT_TRANSPARENCY_TOLERANCE_MS
      ? []
      : [
          `${describeTrial(trial)}: caller ${caller.id} departed at ${caller.departedAt - START}, but at ${twinDeparture === null ? 'never' : twinDeparture - START} without the callers that left`,
        ];
  });
}

interface SimulationTotals {
  readonly departures: number;
  readonly rejections: number;
  readonly pauses: number;
  readonly trialsWithRejections: number;
}

describe('createRateLimiter: 3,000 seeded virtual-clock trials (M1-03 review harness, M1-12 §8.2)', () => {
  it(
    'terminates, conforms to the bucket, holds pauses, keeps FIFO, sends one probe after a pause, and an abandoned wait delays nobody',
    async () => {
      const violations: string[] = [];
      let totals: SimulationTotals = {
        departures: 0,
        rejections: 0,
        pauses: 0,
        trialsWithRejections: 0,
      };
      for (let index = 0; index < TRIALS; index += 1) {
        const trial = generateTrial(index);
        const run = await playTrial(trial, new Set());
        const left = new Set(
          run.callers.filter((caller) => caller.rejectedAt !== null).map((caller) => caller.id),
        );
        violations.push(
          ...terminationViolations(trial, run),
          ...conformanceViolations(trial, run),
          ...pauseViolations(trial, run),
          ...fifoViolations(trial, run),
          ...probeViolations(trial, run),
        );
        if (left.size > 0) {
          violations.push(...transparencyViolations(trial, run, await playTrial(trial, left)));
        }
        totals = {
          departures: totals.departures + departuresOf(run).length,
          rejections: totals.rejections + left.size,
          pauses: totals.pauses + run.pauses.length,
          trialsWithRejections: totals.trialsWithRejections + (left.size > 0 ? 1 : 0),
        };
      }
      expect(violations.slice(0, 20)).toEqual([]);
      // The generator really exercised aborts and pauses (a harness that never aborts proves nothing).
      expect(totals.departures).toBeGreaterThan(30_000);
      expect(totals.rejections).toBeGreaterThan(1_000);
      expect(totals.trialsWithRejections).toBeGreaterThan(1_000);
      expect(totals.pauses).toBeGreaterThan(20_000);
    },
    SIMULATION_TIMEOUT_MS,
  );

  it('is deterministic: replaying a trial reproduces every departure and rejection', async () => {
    for (const index of [0, 1, 7, 42, 999, 2_999]) {
      const trial = generateTrial(index);
      expect(generateTrial(index)).toEqual(trial);
      expect(await playTrial(trial, new Set())).toEqual(await playTrial(trial, new Set()));
    }
  });
});
