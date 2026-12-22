/**
 * Test support (never imported by production code), M1-16: a `node --import` preload that makes a
 * spawned `ingest` CLI process answer every HTTP request from recorded fixtures, so cross-process
 * tests run the real command without touching the network:
 *
 *   node --conditions=development --import tsx --import <this file> packages/ingest/src/cli.ts …
 *
 * It replaces `globalThis.fetch`, which the CLI's HttpClient calls when no fetch is injected, with
 * `replayFetch` over JUST_US_TEST_REPLAY_DIRECTORY: a request without a recorded exchange fails with
 * HttpFixtureMissingError, never a live call. With JUST_US_TEST_FETCH_GATE set, every request first
 * waits until that file exists, so a test can hold the process inside its run lock for as long as it
 * needs (the lock is taken before the first request).
 */
import { access } from 'node:fs/promises';
import { replayFetch } from '@just-us/shared';
import { z } from 'zod';
import { REPLAY_PRELOAD_ENV } from './replay-preload-env.js';

const GATE_POLL_MILLIS = 50;

const preloadEnvSchema = z.object({
  [REPLAY_PRELOAD_ENV.directory]: z.string().min(1),
  [REPLAY_PRELOAD_ENV.gate]: z.string().min(1).optional(),
});

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    // A missing gate file is the expected "keep waiting" answer; anything else is a broken test.
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

async function waitForGate(path: string): Promise<void> {
  while (!(await fileExists(path))) {
    await new Promise((resolve) => setTimeout(resolve, GATE_POLL_MILLIS));
  }
}

function toUrl(input: Parameters<typeof fetch>[0]): URL {
  if (input instanceof URL) {
    return input;
  }
  return new URL(typeof input === 'string' ? input : input.url);
}

const env = preloadEnvSchema.parse(process.env);
const replay = replayFetch({ directory: env[REPLAY_PRELOAD_ENV.directory] });
const gate = env[REPLAY_PRELOAD_ENV.gate];

globalThis.fetch = async (input, init = {}) => {
  if (gate !== undefined) {
    await waitForGate(gate);
  }
  return replay(toUrl(input), init);
};
