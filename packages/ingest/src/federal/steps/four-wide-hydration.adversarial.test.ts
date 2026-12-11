/**
 * M1-13 U2, tester's adversarial cases for the four-wide pool as the bills step uses it:
 * forEachConcurrently around processItem with a shared, live `results` array.
 * Derived from design §4.4 and the card's attack list; deterministic (hand-settled promises).
 */
import { createLogger, HttpRetryExhaustedError } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { SourceUnavailableError } from '../../common/errors.js';
import type { ItemResult } from '../../common/item-results.js';
import { forEachConcurrently } from './for-each-concurrently.js';
import { loadedOutcome, processItem } from './step-runner.js';

const WIDTH = 4;
const logger = createLogger({ level: 'silent' });

function transportError(): HttpRetryExhaustedError {
  return new HttpRetryExhaustedError({
    endpoint: 'GET https://api.congress.gov/v3/bill/119/hr/1',
    reason: 'max-attempts',
    attempts: [],
  });
}

interface Gate {
  readonly promise: Promise<void>;
  readonly open: () => void;
}
function gate(): Gate {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}
async function flush(): Promise<void> {
  for (let round = 0; round < 20; round += 1) {
    await Promise.resolve();
  }
}

/** Runs the pool the way the bills step does: one shared results array, record after processItem. */
function harness(
  items: readonly string[],
  behaviour: (item: string) => Promise<'ok' | 'transport' | Error>,
) {
  const results: ItemResult[] = [];
  const started: string[] = [];
  const settled: string[] = [];
  const dropped: { readonly error: unknown; readonly item: string }[] = [];
  const run = forEachConcurrently(
    items,
    WIDTH,
    async (item) => {
      started.push(item);
      const result = await processItem({
        key: item,
        previous: results,
        holdWatermarkAt: null,
        logger,
        run: async () => {
          const verdict = await behaviour(item);
          settled.push(item);
          if (verdict === 'ok') {
            return loadedOutcome({ outcome: 'inserted', removed: 0, restored: 0 });
          }
          throw verdict === 'transport' ? transportError() : verdict;
        },
      });
      results.push(result);
    },
    (error, item) => dropped.push({ error, item }),
  );
  return { run, results, started, settled, dropped };
}

describe('four-wide hydration through processItem (adversarial)', () => {
  it('every item is processed exactly once, whatever order they finish in', async () => {
    const items = Array.from({ length: 23 }, (_, index) => `hr${index}`);
    const gates = new Map(items.map((item) => [item, gate()]));
    const h = harness(items, async (item) => {
      await gates.get(item)?.promise;
      return 'ok';
    });
    await flush();
    expect(h.started).toEqual(items.slice(0, WIDTH));
    // Finish in reverse of start order within whatever is running, repeatedly.
    for (let guard = 0; guard < 100 && h.results.length < items.length; guard += 1) {
      const running = h.started.filter((item) => !h.settled.includes(item));
      for (const item of running.toReversed()) {
        gates.get(item)?.open();
        await flush();
      }
    }
    await h.run;
    expect(h.results.map((result) => result.key).toSorted()).toEqual(items.toSorted());
    expect(new Set(h.started).size).toBe(items.length);
    expect(h.started).toEqual(items);
  });

  it('a fatal rejection in slot 2 lets slots 1, 3, 4 settle and be recorded, starts nothing new, rethrows it', async () => {
    const items = ['a', 'b', 'c', 'd', 'e', 'f'];
    const gates = new Map(items.map((item) => [item, gate()]));
    const fatal = new Error('programmer error in b');
    const h = harness(items, async (item) => {
      await gates.get(item)?.promise;
      return item === 'b' ? fatal : 'ok';
    });
    const outcome = h.run.then(
      () => null,
      (error: unknown) => error,
    );
    await flush();
    gates.get('b')?.open();
    await flush();
    // b rejected, but the pool has not surfaced it while a, c, d are still pending.
    expect(h.started).toEqual(['a', 'b', 'c', 'd']);
    let surfaced = false;
    void outcome.then(() => {
      surfaced = true;
    });
    await flush();
    expect(surfaced).toBe(false);
    gates.get('a')?.open();
    gates.get('c')?.open();
    gates.get('d')?.open();
    expect(await outcome).toBe(fatal);
    expect(h.started).toEqual(['a', 'b', 'c', 'd']);
    // The three surviving slots were not cancelled: their results are recorded.
    expect(h.results.map((result) => result.key).toSorted()).toEqual(['a', 'c', 'd']);
  });

  it('five consecutive transport failures trip the breaker once; pending slots settle; nothing later starts', async () => {
    const items = Array.from({ length: 12 }, (_, index) => `b${index}`);
    const gates = new Map(items.map((item) => [item, gate()]));
    const h = harness(items, async (item) => {
      await gates.get(item)?.promise;
      return 'transport';
    });
    const outcome = h.run.then(
      () => null,
      (error: unknown) => error,
    );
    await flush();
    // Fail slots in order; b4 starts when b0 finishes and so on.
    for (const item of items) {
      if (!h.started.includes(item)) {
        break;
      }
      gates.get(item)?.open();
      await flush();
    }
    const error = await outcome;
    expect(error).toBeInstanceOf(SourceUnavailableError);
    expect((error as SourceUnavailableError).consecutiveFailures).toBeGreaterThanOrEqual(5);
    // The breaker needs five failures; the pool began at most four plus the replacements that
    // had started before the fifth failure completed: never the whole list.
    expect(h.started.length).toBeLessThan(items.length);
    expect(new Set(h.started).size).toBe(h.started.length);
    // Failed items recorded before the breaker are all transport and keyed distinctly.
    expect(new Set(h.results.map((result) => result.key)).size).toBe(h.results.length);
  });

  it('a success completing between failures keeps the run below the breaker', async () => {
    // 4 failures, then a success, then 4 failures: never 5 in a row in completion order.
    const verdicts: readonly ('ok' | 'transport')[] = [
      'transport',
      'transport',
      'transport',
      'transport',
      'ok',
      'transport',
      'transport',
      'transport',
      'transport',
    ];
    const items = verdicts.map((_, index) => `s${index}`);
    const gates = new Map(items.map((item) => [item, gate()]));
    const h = harness(items, async (item) => {
      await gates.get(item)?.promise;
      return verdicts[items.indexOf(item)] ?? 'ok';
    });
    // Complete strictly in input order, one at a time.
    for (const item of items) {
      await flush();
      gates.get(item)?.open();
    }
    await h.run;
    expect(h.results).toHaveLength(items.length);
    expect(h.results.filter((result) => result.kind === 'failed')).toHaveLength(8);
  });

  it('two rejections: the first is rethrown and the run still ends (the second is dropped; reported as an observation)', async () => {
    const e1 = new Error('first');
    const e2 = new Error('second');
    const gates = new Map(['a', 'b', 'c'].map((item) => [item, gate()]));
    const h = harness(['a', 'b', 'c'], async (item) => {
      await gates.get(item)?.promise;
      return item === 'a' ? e1 : item === 'b' ? e2 : 'ok';
    });
    const outcome = h.run.then(
      () => null,
      (error: unknown) => error,
    );
    await flush();
    gates.get('a')?.open();
    await flush();
    gates.get('b')?.open();
    gates.get('c')?.open();
    expect(await outcome).toBe(e1);
    expect(h.started).toEqual(['a', 'b', 'c']);
  });
});
