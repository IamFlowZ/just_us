/**
 * Pins the one assumption the point's privacy rests on (design §5.1 item 8): when a connection
 * fails, the runtime's own error names the host and port, never the path or the query, so the
 * retry-exhausted message built from it cannot carry a point. The Census host policy hides the
 * query in everything the HTTP client builds itself; the transport's error text is the one thing it
 * does not control, and the shared redaction only knows street addresses, not coordinate pairs.
 *
 * Loopback only: it dials a port it has just freed on 127.0.0.1, so nothing leaves the machine and
 * no resident or Census data is involved. The point is the Statehouse's, from the recorded fixture.
 */
import { createServer } from 'node:net';
import { createHttpClient, HttpRetryExhaustedError, instantClock } from '@just-us/shared';
import { beforeAll, describe, expect, it } from 'vitest';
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

/** A loopback port that was just free: connecting to it is refused at once. */
async function freshlyClosedLoopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : undefined;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (port === undefined) {
    throw new Error('the loopback server has no port');
  }
  return port;
}

describe('the runtime’s own connection error names the host and port, not the request (design §5.1 item 8)', () => {
  it('a refused connection, through the real HTTP client and the real fetch, carries no query and no point', async () => {
    const port = await freshlyClosedLoopbackPort();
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

    expect(thrown).toBeInstanceOf(HttpRetryExhaustedError);
    expect(
      findLeaks({ thrown: describeThrown(thrown) }, [
        ...pointLeakFragments(recordings.statehousePoint),
        '?x=',
        '&y=',
        'benchmark=',
        'coordinates?',
      ]),
    ).toEqual([]);
    const { attempts } = thrown as HttpRetryExhaustedError;
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.outcome).toMatchObject({ kind: 'network', errorCode: 'ECONNREFUSED' });
    expect(describeThrown(thrown)).toContain(`127.0.0.1:${port}`);
  });
});
