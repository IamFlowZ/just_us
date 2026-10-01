/**
 * Acceptance test for the tester's explicit security requirement: "Never log the API key; assert
 * that no output contains it." The key is synthetic (a fresh random UUID per test), never the one in
 * `.env`: the test must run without a `.env`, and a failing `not.toContain(rawKey)` prints the key
 * it looked for, which must never be a real secret. A unique random value is as strong a probe as a
 * real key, because nothing but the Secret itself could have produced it. Driven entirely against
 * the recorded fixtures via `replayFetch`, so no live request is ever made. Independent of the
 * implementer's own tests.
 */
import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import {
  createHttpClient,
  createSecret,
  type FetchFunction,
  replayFetch,
  type Secret,
} from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { CLIENT_FIXTURES_DIRECTORY } from '../test-support/recorded-fixtures.js';
import { createOpenStatesClient } from './open-states-client.js';

/** A synthetic key, unique per call. */
function syntheticApiKey(): Secret<'OPENSTATES_API_KEY'> {
  return createSecret('OPENSTATES_API_KEY', randomUUID());
}

describe('security: the OPENSTATES_API_KEY is never present in any observable output', () => {
  it('the Secret wrapper redacts it from toString, template interpolation, JSON.stringify and util.inspect', () => {
    const secret = syntheticApiKey();
    const rawKey = secret.reveal();
    expect(rawKey.length).toBeGreaterThan(0);

    expect(String(secret)).not.toContain(rawKey);
    expect(`key is ${secret}`).not.toContain(rawKey);
    expect(JSON.stringify({ apiKey: secret })).not.toContain(rawKey);
    expect(inspect(secret)).not.toContain(rawKey);
    expect(inspect({ nested: { apiKey: secret } }, { depth: null })).not.toContain(rawKey);
  });

  it('a real client built with the key sends it only as a header: never in the URL, and a thrown error never carries it', async () => {
    const secret = syntheticApiKey();
    const rawKey = secret.reveal();

    const capturedUrls: string[] = [];
    const capturingFetch: FetchFunction = async (url, init) => {
      capturedUrls.push(url.href);
      return replayFetch({ directory: CLIENT_FIXTURES_DIRECTORY })(url, init);
    };
    const http = createHttpClient({ fetch: capturingFetch });
    const client = createOpenStatesClient({ http, apiKey: secret });

    await client.getJurisdiction();
    expect(capturedUrls).not.toHaveLength(0);
    for (const url of capturedUrls) {
      expect(url).not.toContain(rawKey);
    }

    // A request with no matching recording (never sent over the network: replayFetch fails closed)
    // still must not leak the key through its thrown error.
    let thrown: unknown;
    try {
      const generator = client.listPeople({
        kind: 'ids',
        ids: ['ocd-person/00000000-0000-0000-0000-000000000000'],
      });
      await generator.next();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    const error = thrown as Error;
    expect(error.message).not.toContain(rawKey);
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(rawKey);
    expect(inspect(error, { depth: null })).not.toContain(rawKey);
    for (const url of capturedUrls) {
      expect(url).not.toContain(rawKey);
    }
  });
});
