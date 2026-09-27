/**
 * Exhaustiveness guard for switch statements and if/else chains over union types.
 * The compiler rejects the call site unless `value` has been narrowed to `never`.
 */
export function assertNever(value: never, context = 'Unhandled variant'): never {
  throw new Error(`${context}: ${JSON.stringify(value)}`);
}
