/**
 * Test support, M1-16: the variables `replay-fetch-preload.ts` reads, in their own module so a test
 * can name them without importing the preload (which replaces `globalThis.fetch` on import).
 */
export const REPLAY_PRELOAD_ENV = {
  /** A directory of recorded exchanges (`replayFetch`'s files). */
  directory: 'JUST_US_TEST_REPLAY_DIRECTORY',
  /** Optional: every request waits until this file exists. */
  gate: 'JUST_US_TEST_FETCH_GATE',
} as const;
