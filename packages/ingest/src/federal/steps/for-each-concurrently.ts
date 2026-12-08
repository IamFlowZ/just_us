/**
 * A bounded worker pool for the bills step's refresh and hydration phases (M1-13 U2, design §3.4,
 * §4.4). Federal-only for now (M1-08's placement rule); it moves to `common/` when a second family
 * needs it.
 */

/**
 * Calls `work` for each item with at most `concurrency` calls pending, starting them in input order.
 * `work` reports item failures as values (processItem's results), so a rejection means the step must
 * end (a fatal error, the transport breaker): no further item starts, the pending calls settle, and
 * the first rejection is rethrown unchanged, so callers classify it exactly as the sequential loop's
 * error. Every later rejection (another call that was already pending) is handed to
 * `reportDroppedRejection` with its item before the first is rethrown: none is swallowed.
 * concurrency 1 is exactly the sequential loop it replaces; [] resolves at once.
 * @throws RangeError when concurrency is not a positive safe integer.
 */
export async function forEachConcurrently<TItem>(
  items: readonly TItem[],
  concurrency: number,
  work: (item: TItem) => Promise<void>,
  reportDroppedRejection: (error: unknown, item: TItem) => void,
): Promise<void> {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new RangeError(
      `forEachConcurrently: concurrency must be a positive safe integer, got ${concurrency}`,
    );
  }
  // One iterator shared by the workers of this call: each takes the next item in input order.
  const remaining = items.values();
  const rejections: { readonly error: unknown; readonly item: TItem }[] = [];
  const runWorker = async (): Promise<void> => {
    for (const item of remaining) {
      try {
        await work(item);
      } catch (error) {
        rejections.push({ error, item });
      }
      if (rejections.length > 0) {
        // Every worker checks this after its own item, so none starts another one.
        return;
      }
    }
  };
  const workers = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workers }, () => runWorker()));
  const [first, ...dropped] = rejections;
  if (first === undefined) {
    return;
  }
  for (const rejection of dropped) {
    reportDroppedRejection(rejection.error, rejection.item);
  }
  throw first.error;
}
