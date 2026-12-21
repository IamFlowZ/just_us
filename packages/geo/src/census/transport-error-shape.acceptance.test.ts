/**
 * Pins the one assumption the point's privacy rests on (design §5.1 item 8): when a connection
 * fails, the runtime's own error names the host and port, never the path or the query, so the
 * retry-exhausted message built from it cannot carry a point. The Census host policy hides the
 * query in everything the HTTP client builds itself, and since M1-15 the client also strips the
 * request's query from the transport's own error text, cause chain and stack before the error leaves
 * it. This pin stays as the live guard underneath that: it shows what the real transport says.
 *
 * A documented exception to the unit tier's no-I/O rule (CLAUDE.md), kept after the M1-14 review:
 * it opens real loopback sockets because only Node 24's own fetch (undici) can show which parts of a
 * URL its transport errors name, and the privacy argument above relies on that being host:port only.
 * A fake transport would merely restate the assumption. Where this environment denies listening on
 * loopback (EACCES or EPERM, as some sandboxes do), the test is skipped with that reason instead of
 * failing; any other error still fails it.
 *
 * Loopback only: it dials a port it has just freed on 127.0.0.1, so nothing leaves the machine and
 * no resident or Census data is involved. The point is the Statehouse's, from the recorded fixture.
 */
import { createServer } from 'node:net';
import { createHttpClient, HttpRetryExhaustedError, instantClock } from '@just-us/shared';
import { beforeAll, describe, expect, it, type TestContext } from 'vitest';
import { z } from 'zod';
import {
  type CascadeRecordings,
  describeThrown,
  findLeaks,
  loadCascadeRecordings,
  pointLeakFragments,
  rejectionOf,
} from '../testing/cascade-acceptance-support.js';

let recordings: CascadeRecordings;

beforeAll(async () => {
  recordings = await loadCascadeRecordings();
});

/** The errno codes with which an environment refuses to let a process listen (some sandboxes do). */
const LISTEN_DENIED_CODES = ['EACCES', 'EPERM'] as const;

/** One of {@link LISTEN_DENIED_CODES}. */
type ListenDeniedCode = (typeof LISTEN_DENIED_CODES)[number];

/** A loopback port that was just free, or the code with which this environment denied the listen. */
type LoopbackPortProbe =
  | { readonly kind: 'port'; readonly port: number }
  | { readonly kind: 'listen-denied'; readonly code: ListenDeniedCode };

/** The denial code of a failed listen, or undefined for any other failure, which must fail the test. */
function listenDeniedCode(error: unknown): ListenDeniedCode | undefined {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return LISTEN_DENIED_CODES.find((denied) => denied === code);
}

/** Why the test is skipped when listening on loopback is denied. */
function listenDeniedSkipNote(code: ListenDeniedCode): string {
  return `listening on 127.0.0.1 was denied (${code}), so the shape of undici's connection errors cannot be pinned in this environment; run it where loopback sockets are allowed`;
}

/** A loopback port that was just free (connecting to it is refused at once), unless listening is denied. */
async function freshlyClosedLoopbackPort(): Promise<LoopbackPortProbe> {
  const server = createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    const code = listenDeniedCode(error);
    if (code === undefined) {
      throw error;
    }
    return { kind: 'listen-denied', code };
  }
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : undefined;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (port === undefined) {
    throw new Error('the loopback server has no port');
  }
  return { kind: 'port', port };
}

describe('the runtime’s own connection error names the host and port, not the request (design §5.1 item 8)', () => {
  it('a refused connection, through the real HTTP client and the real fetch, carries no query and no point', async (context: TestContext): Promise<void> => {
    const loopback = await freshlyClosedLoopbackPort();
    if (loopback.kind === 'listen-denied') {
      context.skip(listenDeniedSkipNote(loopback.code));
    }
    const { port } = loopback;
    const { x, y } = recordings.statehousePoint;
    const url = new URL(`http://127.0.0.1:${port}/geocoder/geographies/coordinates`);
    url.searchParams.append('x', String(x));
    url.searchParams.append('y', String(y));
    url.searchParams.append('benchmark', 'Public_AR_Current');
    const http = createHttpClient({
      fetch: (target, init) => globalThis.fetch(target, init),
      clock: instantClock(Date.parse('2026-10-03T15:00:00Z')),
    });

    const thrown = await rejectionOf(http.getJson(url, z.unknown(), { maxAttempts: 1 }));

    if (!(thrown instanceof HttpRetryExhaustedError)) {
      throw thrown;
    }
    expect(
      findLeaks({ thrown: describeThrown(thrown) }, [
        ...pointLeakFragments(recordings.statehousePoint),
        '?x=',
        '&y=',
        'benchmark=',
        'coordinates?',
      ]),
    ).toEqual([]);
    const { attempts } = thrown;
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.outcome).toMatchObject({ kind: 'network', errorCode: 'ECONNREFUSED' });
    expect(describeThrown(thrown)).toContain(`127.0.0.1:${port}`);
  });
});

describe('the loopback probe skips the test only when listening is denied', () => {
  it.each([
    [
      'EACCES',
      Object.assign(new Error('listen EACCES: permission denied'), { code: 'EACCES' }),
      'EACCES',
    ],
    [
      'EPERM',
      Object.assign(new Error('listen EPERM: operation not permitted'), { code: 'EPERM' }),
      'EPERM',
    ],
    [
      'EADDRINUSE',
      Object.assign(new Error('listen EADDRINUSE: address already in use'), { code: 'EADDRINUSE' }),
      undefined,
    ],
    ['an error without a code', new Error('listen failed'), undefined],
    ['a thrown string naming a denial code', 'EACCES', undefined],
  ])('%s', (_name, error, expected) => {
    expect(listenDeniedCode(error)).toBe(expected);
  });
});
