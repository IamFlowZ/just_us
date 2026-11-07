import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { instantClock, systemClock } from './clock.js';
import { perMinute, perSecond, type RateLimitPolicy } from './host-policy.js';
import { createRateLimiter } from './rate-limiter.js';
import { fixedNowReplayClock, settle } from './testing/fake-http.js';
import { createVirtualClock, seededRandom } from './testing/virtual-clock.js';

/**
 * M1-12 AC5, tester's attack on the re-plan after an aborted wait. Independent of the
 * implementer's harness: its own generator (a coarse 500 ms grid, so aborts, pause ends and
 * arrivals collide constantly), its own conformance checker, seeds 3001-3600, and hand-built
 * adversarial schedules.
 */

const START = Date.parse('2026-10-03T12:00:00.000Z');
const GRID_MS = 500;
const SEEDS_FROM = 3_001;
const SEEDS_TO = 3_600;
const TOLERANCE = 1e-6;
const SIMULATION_TIMEOUT_MS = 120_000;

// ---------------------------------------------------------------------------------------------
// Fake-timer scenarios on the real system clock: the limiter must not leak timers.
// ---------------------------------------------------------------------------------------------

describe('rate limiter: aborted waits under fake timers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('all queued callers aborting at once leaves no timer behind and no slot lost', async () => {
    const limiter = createRateLimiter(perSecond(0.1, 1), systemClock); // one slot per 10 s
    expect(await limiter.acquire()).toBe(0);
    const controller = new AbortController();
    const waiters = Array.from({ length: 9 }, () => settle(limiter.acquire(controller.signal)));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    const reason = new Error('Ctrl-C');
    controller.abort(reason);
    const results = await Promise.all(waiters);
    for (const result of results) {
      expect(result).toEqual({ status: 'rejected', reason });
    }
    expect(vi.getTimerCount()).toBe(0);
    // Every returned token is back: the next caller is due 10 s after the one that left at T0.
    const next = settle(limiter.acquire());
    await vi.advanceTimersByTimeAsync(8_999);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await next).toEqual({ status: 'fulfilled', value: 9_000 });
    expect(Date.now() - START).toBe(10_000);
  });

  it('keeps FIFO and loses no slot when the first, middle and last of five waiters abort', async () => {
    const limiter = createRateLimiter(perSecond(1, 1), systemClock);
    await limiter.acquire(); // T0 departs; w1..w5 are due at +1..+5 s
    const aborts = Array.from({ length: 5 }, () => new AbortController());
    const departures: number[] = [];
    const waiters = aborts.map((controller, index) =>
      settle(
        limiter.acquire(controller.signal).then((waited) => {
          departures[index] = Date.now() - START;
          return waited;
        }),
      ),
    );
    await vi.advanceTimersByTimeAsync(500);
    aborts[0]?.abort(new Error('first'));
    aborts[2]?.abort(new Error('middle'));
    aborts[4]?.abort(new Error('last'));
    await vi.advanceTimersByTimeAsync(10_000);
    const results = await Promise.all(waiters);
    expect(results.map((result) => result.status)).toEqual([
      'rejected',
      'fulfilled',
      'rejected',
      'fulfilled',
      'rejected',
    ]);
    // Survivors keep their order and move up into the freed slots (+1 s, +2 s), not +2/+4.
    expect(departures[1]).toBe(1_000);
    expect(departures[3]).toBe(2_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('woken-early waiters cancel their old timers: one timer per live waiter', async () => {
    const limiter = createRateLimiter(perSecond(1, 1), systemClock);
    await limiter.acquire();
    const abortFirst = new AbortController();
    const first = settle(limiter.acquire(abortFirst.signal));
    const second = settle(limiter.acquire());
    const third = settle(limiter.acquire());
    await vi.advanceTimersByTimeAsync(100);
    expect(vi.getTimerCount()).toBe(3);
    abortFirst.abort(new Error('gone'));
    await first;
    expect(vi.getTimerCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await second).toMatchObject({ status: 'fulfilled' });
    expect(await third).toMatchObject({ status: 'fulfilled' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('an abort landing exactly at the end of a pause neither loses nor duplicates a slot', async () => {
    const limiter = createRateLimiter(perSecond(1, 4), systemClock);
    // Drain the burst so every later caller must wait, then pause 5 s.
    for (let taken = 0; taken < 4; taken += 1) {
      await limiter.acquire();
    }
    limiter.pauseUntil(START + 5_000);
    const abortProbe = new AbortController();
    const probeSettled = settle(limiter.acquire(abortProbe.signal));
    const secondDepartedAt: number[] = [];
    const thirdDepartedAt: number[] = [];
    const second = settle(limiter.acquire().then(() => secondDepartedAt.push(Date.now() - START)));
    const third = settle(limiter.acquire().then(() => thirdDepartedAt.push(Date.now() - START)));
    await vi.advanceTimersByTimeAsync(4_999);
    // Abort at 4,999 ms, then the clock reaches the pause end.
    abortProbe.abort(new Error('probe gone'));
    await probeSettled;
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await second).status).toBe('fulfilled');
    expect((await third).status).toBe('fulfilled');
    // The next waiter becomes the probe at the pause end, the following one a second later.
    expect(secondDepartedAt).toEqual([5_000]);
    expect(thirdDepartedAt).toEqual([6_000]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborting the probe at the very instant the pause ends: survivors still leave one per slot', async () => {
    const limiter = createRateLimiter(perSecond(1, 4), systemClock);
    for (let taken = 0; taken < 4; taken += 1) {
      await limiter.acquire();
    }
    limiter.pauseUntil(START + 5_000);
    const abortProbe = new AbortController();
    const probe = settle(limiter.acquire(abortProbe.signal));
    const departures: number[] = [];
    const rest = [0, 1].map(() =>
      settle(limiter.acquire().then(() => departures.push(Date.now() - START))),
    );
    // Schedule the abort as a timer at the same instant the probe is due.
    setTimeout(() => abortProbe.abort(new Error('abort at pause end')), 5_000);
    await vi.advanceTimersByTimeAsync(20_000);
    const probeResult = await probe;
    // Whichever side of the race wins, the other two callers depart at the pause end or a slot later, never together.
    if (probeResult.status === 'fulfilled') {
      expect(departures).toEqual([6_000, 7_000]);
    } else {
      expect(departures).toEqual([5_000, 6_000]);
    }
    await Promise.all(rest);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('an already-aborted caller that must wait rejects at once, takes nothing, and arms no timer', async () => {
    const limiter = createRateLimiter(perSecond(1, 1), systemClock);
    await limiter.acquire();
    const controller = new AbortController();
    const reason = new Error('already');
    controller.abort(reason);
    await expect(limiter.acquire(controller.signal)).rejects.toBe(reason);
    expect(vi.getTimerCount()).toBe(0);
    const next = settle(limiter.acquire());
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await next).toEqual({ status: 'fulfilled', value: 1_000 });
  });

  it('a caller aborted during a pause gives its token back: the next caller leaves at the pause end', async () => {
    const limiter = createRateLimiter(perMinute(10, 1), systemClock);
    await limiter.acquire();
    limiter.pauseUntil(START + 30_000);
    const abort = new AbortController();
    const gone = settle(limiter.acquire(abort.signal));
    let nextDepartedAt = -1;
    const next = settle(
      limiter.acquire().then(() => {
        nextDepartedAt = Date.now() - START;
      }),
    );
    await vi.advanceTimersByTimeAsync(1);
    abort.abort(new Error('x'));
    await gone;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await next).toMatchObject({ status: 'fulfilled' });
    // The aborted caller's slot is the probe slot at the pause end; the survivor takes it.
    expect(nextDepartedAt).toBe(30_000);
  });
});

// ---------------------------------------------------------------------------------------------
// Termination on clocks whose `now` does not move.
// ---------------------------------------------------------------------------------------------

describe('rate limiter: termination on non-advancing clocks', () => {
  it('fixedNowReplayClock: aborts, pauses and early wake-ups all end, within the sleep guard', async () => {
    const replay = fixedNowReplayClock(START);
    const limiter = createRateLimiter(perSecond(1, 1), replay.clock);
    await limiter.acquire();
    const controllers = Array.from({ length: 6 }, () => new AbortController());
    const pending = controllers.map((controller, index) =>
      settle(limiter.acquire(index % 2 === 0 ? controller.signal : undefined)),
    );
    limiter.pauseUntil(START + 60_000);
    controllers[0]?.abort(new Error('a'));
    controllers[2]?.abort(new Error('b'));
    limiter.pauseUntil(START + 90_000);
    controllers[4]?.abort(new Error('c'));
    const results = await Promise.all(pending);
    expect(results.map((result) => result.status)).toEqual([
      'rejected',
      'fulfilled',
      'rejected',
      'fulfilled',
      'rejected',
      'fulfilled',
    ]);
    expect(replay.sleeps.length).toBeLessThan(100);
  });

  it('instantClock: the same schedule ends and every survivor is released', async () => {
    const clock = instantClock(START);
    const limiter = createRateLimiter(perSecond(1, 1), clock);
    await limiter.acquire();
    const controllers = Array.from({ length: 6 }, () => new AbortController());
    const pending = controllers.map((controller, index) =>
      settle(limiter.acquire(index % 2 === 0 ? controller.signal : undefined)),
    );
    limiter.pauseUntil(START + 60_000);
    controllers[0]?.abort(new Error('a'));
    controllers[2]?.abort(new Error('b'));
    controllers[4]?.abort(new Error('c'));
    const results = await Promise.all(pending);
    expect(results.map((result) => result.status)).toEqual([
      'rejected',
      'fulfilled',
      'rejected',
      'fulfilled',
      'rejected',
      'fulfilled',
    ]);
  });

  it('instantClock: an abort racing a wake-up never leaves a caller hanging', async () => {
    for (let trial = 0; trial < 50; trial += 1) {
      const limiter = createRateLimiter(perSecond(2, 2), instantClock(START));
      await limiter.acquire();
      await limiter.acquire();
      const aborts = Array.from({ length: 5 }, () => new AbortController());
      const pending = aborts.map((controller) => settle(limiter.acquire(controller.signal)));
      aborts[trial % 5]?.abort(new Error(`trial ${trial}`));
      limiter.pauseUntil(START + 1_000 * (trial % 7));
      aborts[(trial + 2) % 5]?.abort(new Error('second'));
      await Promise.all(pending);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The tester's simulation: own generator, own conformance checker, seeds 3001-3600.
// ---------------------------------------------------------------------------------------------

type Event =
  | {
      readonly kind: 'acquire';
      readonly id: number;
      readonly at: number;
      readonly abortAfter: number | null;
    }
  | { readonly kind: 'pause'; readonly at: number; readonly duration: number }
  | { readonly kind: 'abort-everyone'; readonly at: number };

interface Trial {
  readonly seed: number;
  readonly policy: RateLimitPolicy;
  readonly events: readonly Event[];
  readonly flush: boolean;
}

interface Caller {
  readonly id: number;
  readonly order: number;
  readonly arrivedAt: number;
  departedAt: number | null;
  rejectedAt: number | null;
  readonly wasAbortedAt: number | null;
}

interface Pause {
  readonly setAt: number;
  readonly until: number;
}

interface Outcome {
  readonly callers: readonly Caller[];
  readonly pauses: readonly Pause[];
  readonly endedAt: number;
  readonly lastMeaningfulInstant: number;
}

function generate(seed: number): Trial {
  const random = seededRandom(seed);
  const pick = (spread: number): number => Math.floor(random() * spread);
  const burst = 1 + pick(5);
  const rate = [0.5, 1, 2, 4][pick(4)] ?? 1;
  const count = 6 + pick(40);
  const events: Event[] = [];
  let id = 0;
  for (let index = 0; index < count; index += 1) {
    const at = START + GRID_MS * pick(60);
    const dice = random();
    if (dice < 0.62) {
      events.push({
        kind: 'acquire',
        id,
        at,
        abortAfter: random() < 0.4 ? GRID_MS * pick(12) : null,
      });
      id += 1;
    } else if (dice < 0.92) {
      events.push({ kind: 'pause', at, duration: GRID_MS * pick(24) });
    } else {
      events.push({ kind: 'abort-everyone', at });
    }
  }
  return { seed, policy: perSecond(rate, burst), events, flush: seed % 2 === 0 };
}

async function play(trial: Trial, without: ReadonlySet<number>): Promise<Outcome> {
  const virtual = createVirtualClock(START);
  const limiter = createRateLimiter(trial.policy, virtual.clock);
  const callers = new Map<number, Caller>();
  const controllers = new Map<number, AbortController>();
  const pauses: Pause[] = [];
  let order = 0;
  let lastMeaningfulInstant = START;
  const touch = (instant: number): void => {
    lastMeaningfulInstant = Math.max(lastMeaningfulInstant, instant);
  };
  for (const event of trial.events) {
    touch(event.at);
    if (event.kind === 'pause') {
      virtual.at(event.at, () => {
        const setAt = virtual.clock.now();
        limiter.pauseUntil(setAt + event.duration);
        if (event.duration > 0) {
          pauses.push({ setAt, until: setAt + event.duration });
          touch(setAt + event.duration);
        }
      });
    } else if (event.kind === 'abort-everyone') {
      virtual.at(event.at, () => {
        for (const controller of controllers.values()) {
          controller.abort(new Error('everyone'));
        }
      });
    } else if (!without.has(event.id)) {
      const controller = new AbortController();
      controllers.set(event.id, controller);
      virtual.at(event.at, () => {
        const caller: Caller = {
          id: event.id,
          order,
          arrivedAt: virtual.clock.now(),
          departedAt: null,
          rejectedAt: null,
          wasAbortedAt: null,
        };
        order += 1;
        callers.set(event.id, caller);
        limiter.acquire(controller.signal).then(
          () => {
            caller.departedAt = virtual.clock.now();
          },
          () => {
            caller.rejectedAt = virtual.clock.now();
          },
        );
      });
      if (event.abortAfter !== null) {
        touch(event.at + event.abortAfter);
        virtual.at(event.at + event.abortAfter, () => controller.abort(new Error('own')));
      }
    }
  }
  await virtual.run({ flushBetweenTimers: trial.flush });
  return {
    callers: [...callers.values()],
    pauses,
    endedAt: virtual.clock.now(),
    lastMeaningfulInstant,
  };
}

function describe_(trial: Trial): string {
  return `seed ${trial.seed} (rate ${trial.policy.tokensPerSecond}/s, burst ${trial.policy.burst}, flush ${trial.flush})`;
}

function violations(trial: Trial, outcome: Outcome): readonly string[] {
  const found: string[] = [];
  const label = describe_(trial);
  const { callers, pauses } = outcome;
  const rate = trial.policy.tokensPerSecond;
  const burst = trial.policy.burst;

  for (const caller of callers) {
    if (caller.departedAt === null && caller.rejectedAt === null) {
      found.push(`${label}: caller ${caller.id} never settled`);
    }
  }
  // No stale timer: the virtual clock stops at the last instant anything was scheduled for.
  if (outcome.endedAt > outcome.lastMeaningfulInstant + 24 * 3_600_000) {
    found.push(`${label}: clock ran to ${outcome.endedAt}`);
  }
  const departures = callers
    .flatMap((caller) => (caller.departedAt === null ? [] : [caller.departedAt]))
    .toSorted((left, right) => left - right);

  // Conformance: any run of consecutive departures obeys burst + rate * span.
  for (let from = 0; from < departures.length; from += 1) {
    for (let to = from; to < departures.length; to += 1) {
      const span = ((departures[to] ?? 0) - (departures[from] ?? 0)) / 1_000;
      if (to - from + 1 > burst + rate * span + TOLERANCE) {
        found.push(`${label}: ${to - from + 1} departures in ${span} s`);
      }
    }
  }
  // Pause hold: nobody departs strictly inside a pause.
  for (const pause of pauses) {
    for (const departure of departures) {
      if (departure > pause.setAt && departure < pause.until) {
        found.push(
          `${label}: departure ${departure} inside pause (${pause.setAt}, ${pause.until})`,
        );
      }
    }
  }
  // One probe: after the end E of a maximal pause, up to the next pause being set.
  const intervals = pauses
    .toSorted((left, right) => left.setAt - right.setAt)
    .reduce<Pause[]>((merged, pause) => {
      const last = merged[merged.length - 1];
      if (last !== undefined && pause.setAt <= last.until) {
        return [
          ...merged.slice(0, -1),
          { setAt: last.setAt, until: Math.max(last.until, pause.until) },
        ];
      }
      return [...merged, pause];
    }, []);
  intervals.forEach((interval, index) => {
    const nextSetAt = intervals[index + 1]?.setAt ?? Number.POSITIVE_INFINITY;
    const after = departures.filter((t) => t >= interval.until && t < nextSetAt);
    for (let to = 0; to < after.length; to += 1) {
      const span = ((after[to] ?? 0) - interval.until) / 1_000;
      if (to + 1 > 1 + rate * span + TOLERANCE) {
        found.push(
          `${label}: ${to + 1} departures within ${span} s of pause end ${interval.until}`,
        );
      }
    }
  });
  // FIFO among survivors (ties allowed).
  const survivors = callers
    .filter((caller) => caller.departedAt !== null)
    .toSorted((left, right) => left.order - right.order);
  for (let index = 1; index < survivors.length; index += 1) {
    const previous = survivors[index - 1]?.departedAt ?? 0;
    const current = survivors[index]?.departedAt ?? 0;
    if (current < previous) {
      found.push(`${label}: FIFO broken between orders ${index - 1} and ${index}`);
    }
  }
  return found;
}

describe('rate limiter simulation, tester seeds 3001-3600', () => {
  it(
    'termination, conformance, pause hold, one probe, FIFO and no stale timer hold on every seed',
    async () => {
      const failures: string[] = [];
      let departed = 0;
      let rejected = 0;
      let pausesSeen = 0;
      for (let seed = SEEDS_FROM; seed <= SEEDS_TO; seed += 1) {
        const trial = generate(seed);
        const outcome = await play(trial, new Set());
        failures.push(...violations(trial, outcome));
        departed += outcome.callers.filter((caller) => caller.departedAt !== null).length;
        rejected += outcome.callers.filter((caller) => caller.rejectedAt !== null).length;
        pausesSeen += outcome.pauses.length;
      }
      expect(failures.slice(0, 20)).toEqual([]);
      // The generator must actually exercise the paths under test.
      expect(departed).toBeGreaterThan(1_500);
      expect(rejected).toBeGreaterThan(500);
      expect(pausesSeen).toBeGreaterThan(500);
    },
    SIMULATION_TIMEOUT_MS,
  );

  it(
    'abort transparency: survivors leave as if the aborted callers had never arrived',
    async () => {
      const failures: string[] = [];
      for (let seed = SEEDS_FROM; seed <= SEEDS_TO; seed += 1) {
        const trial = generate(seed);
        const first = await play(trial, new Set());
        const aborted = new Set(
          first.callers.filter((caller) => caller.rejectedAt !== null).map((caller) => caller.id),
        );
        if (aborted.size === 0) {
          continue;
        }
        const twin = await play(trial, aborted);
        const twinById = new Map(twin.callers.map((caller) => [caller.id, caller]));
        for (const caller of first.callers) {
          if (caller.departedAt === null) {
            continue;
          }
          const mirror = twinById.get(caller.id)?.departedAt ?? null;
          if (mirror === null || Math.abs(mirror - caller.departedAt) > 1) {
            failures.push(
              `${describe_(trial)}: caller ${caller.id} left at ${caller.departedAt}, twin at ${mirror}`,
            );
          }
        }
      }
      expect(failures.slice(0, 20)).toEqual([]);
    },
    SIMULATION_TIMEOUT_MS,
  );

  it('hand-built: every caller aborts at the same instant, then a newcomer takes the first free slot', async () => {
    const virtual = createVirtualClock(START);
    const limiter = createRateLimiter(perSecond(1, 1), virtual.clock);
    const controller = new AbortController();
    const departures: number[] = [];
    let rejected = 0;
    virtual.at(START, () => {
      void limiter.acquire().then(() => departures.push(virtual.clock.now() - START));
      for (let index = 0; index < 8; index += 1) {
        limiter.acquire(controller.signal).then(
          () => departures.push(-1),
          () => {
            rejected += 1;
          },
        );
      }
    });
    virtual.at(START + 500, () => controller.abort(new Error('all')));
    virtual.at(START + 600, () => {
      void limiter.acquire().then(() => departures.push(virtual.clock.now() - START));
    });
    await virtual.run({ flushBetweenTimers: true });
    expect(rejected).toBe(8);
    expect(departures).toEqual([0, 1_000]);
  });

  it('hand-built: an abort exactly at a pause end', async () => {
    const virtual = createVirtualClock(START);
    const limiter = createRateLimiter(perSecond(1, 3), virtual.clock);
    const controller = new AbortController();
    const departures: Record<string, number> = {};
    virtual.at(START, () => {
      for (let index = 0; index < 3; index += 1) {
        void limiter.acquire();
      }
      limiter.pauseUntil(START + 4_000);
      limiter.acquire(controller.signal).catch(() => {
        departures['aborted'] = virtual.clock.now() - START;
      });
      void limiter.acquire().then(() => {
        departures['second'] = virtual.clock.now() - START;
      });
      void limiter.acquire().then(() => {
        departures['third'] = virtual.clock.now() - START;
      });
    });
    virtual.at(START + 4_000, () => controller.abort(new Error('at pause end')));
    await virtual.run({ flushBetweenTimers: false });
    // The aborted caller was the probe, due at the pause end; the others depart at 4 s or 5 s.
    expect(departures['aborted']).toBeLessThanOrEqual(4_000);
    const second = departures['second'] ?? -1;
    const third = departures['third'] ?? -1;
    expect(second).toBeGreaterThanOrEqual(4_000);
    expect(third).toBeGreaterThanOrEqual(second + 1_000);
    expect(third).toBeLessThanOrEqual(6_000);
  });
});
