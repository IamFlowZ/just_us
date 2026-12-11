import { describe, expect, it } from 'vitest';
import { forEachConcurrently } from './for-each-concurrently.js';

/** A promise the test settles by hand. */
function deferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
} {
  let resolve: () => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

/** For calls where no rejection is expected: any report fails the test. */
function noDroppedRejection(error: unknown): never {
  throw new Error(`unexpected dropped rejection: ${String(error)}`);
}

/** Lets every queued microtask run. */
async function flush(): Promise<void> {
  for (let round = 0; round < 10; round += 1) {
    await Promise.resolve();
  }
}

describe('forEachConcurrently', () => {
  it('concurrency 1 is strictly sequential, in input order', async () => {
    const events: string[] = [];
    await forEachConcurrently(
      [1, 2, 3],
      1,
      async (item) => {
        events.push(`start ${item}`);
        await flush();
        events.push(`end ${item}`);
      },
      noDroppedRejection,
    );
    expect(events).toEqual(['start 1', 'end 1', 'start 2', 'end 2', 'start 3', 'end 3']);
  });

  it('never has more than `concurrency` calls pending, and starts them in input order', async () => {
    const items = Array.from({ length: 10 }, (_, index) => index);
    const gates = new Map(items.map((item) => [item, deferred()]));
    const started: number[] = [];
    let pending = 0;
    let maxPending = 0;
    const done = forEachConcurrently(
      items,
      3,
      async (item) => {
        started.push(item);
        pending += 1;
        maxPending = Math.max(maxPending, pending);
        await gates.get(item)?.promise;
        pending -= 1;
      },
      noDroppedRejection,
    );
    await flush();
    expect(started).toEqual([0, 1, 2]);
    // Finish out of order: the freed slot takes the next item in input order.
    gates.get(1)?.resolve();
    await flush();
    expect(started).toEqual([0, 1, 2, 3]);
    for (const item of items) {
      gates.get(item)?.resolve();
      await flush();
    }
    await done;
    expect(started).toEqual(items);
    expect(maxPending).toBe(3);
  });

  it('after a rejection starts nothing new, lets the pending calls settle, and rethrows the first', async () => {
    const items = [0, 1, 2, 3, 4, 5];
    const gates = new Map(items.map((item) => [item, deferred()]));
    const started: number[] = [];
    const settled: number[] = [];
    const first = new Error('breaker');
    const dropped: { readonly error: unknown; readonly item: number }[] = [];
    const done = forEachConcurrently(
      items,
      3,
      async (item) => {
        started.push(item);
        try {
          await gates.get(item)?.promise;
        } finally {
          settled.push(item);
        }
      },
      (error, item) => dropped.push({ error, item }),
    ).catch((error: unknown) => error);
    await flush();
    gates.get(0)?.reject(first);
    await flush();
    // Item 0's slot is not refilled; 1 and 2 are still pending.
    expect(started).toEqual([0, 1, 2]);
    const later = new Error('a later rejection is not the one rethrown');
    gates.get(1)?.reject(later);
    gates.get(2)?.resolve();
    expect(await done).toBe(first);
    expect(dropped).toEqual([{ error: later, item: 1 }]);
    expect(started).toEqual([0, 1, 2]);
    expect(settled.toSorted()).toEqual([0, 1, 2]);
  });

  it('two concurrent failures: the first is rethrown unchanged, the second is reported with its item', async () => {
    const gates = new Map([0, 1, 2].map((item) => [item, deferred()]));
    const dropped: { readonly error: unknown; readonly item: number }[] = [];
    const firstFailure = new Error('first failure');
    const secondFailure = new Error('second failure');
    const done = forEachConcurrently(
      [0, 1, 2],
      2,
      async (item) => {
        await gates.get(item)?.promise;
      },
      (error, item) => dropped.push({ error, item }),
    ).catch((error: unknown) => error);
    await flush();
    gates.get(1)?.reject(firstFailure);
    await flush();
    // The report happens only once every pending call has settled, before the rethrow.
    expect(dropped).toEqual([]);
    gates.get(0)?.reject(secondFailure);
    expect(await done).toBe(firstFailure);
    expect(dropped).toEqual([{ error: secondFailure, item: 0 }]);
  });

  it('resolves at once for no items', async () => {
    let calls = 0;
    await forEachConcurrently(
      [],
      4,
      async () => {
        calls += 1;
      },
      noDroppedRejection,
    );
    expect(calls).toBe(0);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects concurrency %s with a RangeError',
    async (concurrency) => {
      await expect(
        forEachConcurrently([1], concurrency, async () => undefined, noDroppedRejection),
      ).rejects.toThrow(RangeError);
    },
  );
});
