import { perMinute } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { type ClientRateLimiter, createClientRateLimiter } from './client-rate-limiter.js';
import { LOOKUP_SETTINGS } from './lookup-settings.js';

const T0 = Date.parse('2026-12-19T12:00:00.000Z');
const MINUTE = 60_000;
const KEY_A = new Uint8Array(32).fill(1);
const KEY_B = new Uint8Array(32).fill(2);

function limiter(
  options: { readonly maxTrackedClients?: number; readonly hmacKey?: Uint8Array } = {},
) {
  return createClientRateLimiter({
    policy: LOOKUP_SETTINGS.perClientRateLimit,
    maxTrackedClients: options.maxTrackedClients ?? LOOKUP_SETTINGS.maxTrackedClients,
    hmacKey: options.hmacKey ?? KEY_A,
  });
}

function takeTimes(subject: ClientRateLimiter, address: string, times: number, now: number) {
  return Array.from({ length: times }, () => subject.take(address, now).kind);
}

describe('createClientRateLimiter (10 at once, then 1 per minute)', () => {
  it('allows ten, refuses the eleventh with Retry-After 60, and allows one more after a minute', () => {
    const subject = limiter();
    expect(takeTimes(subject, '203.0.113.9', 10, T0)).toEqual(Array(10).fill('allowed'));
    expect(subject.take('203.0.113.9', T0)).toEqual({ kind: 'limited', retryAfterSeconds: 60 });
    expect(subject.take('203.0.113.9', T0 + MINUTE - 1).kind).toBe('limited');
    expect(subject.take('203.0.113.9', T0 + MINUTE)).toEqual({ kind: 'allowed' });
    expect(subject.take('203.0.113.9', T0 + MINUTE).kind).toBe('limited');
  });

  it('rounds the wait up to whole seconds', () => {
    const subject = limiter();
    takeTimes(subject, '203.0.113.9', 10, T0);
    expect(subject.take('203.0.113.9', T0 + 30_500)).toEqual({
      kind: 'limited',
      retryAfterSeconds: 30,
    });
    expect(subject.take('203.0.113.9', T0 + 30_001)).toEqual({
      kind: 'limited',
      retryAfterSeconds: 30,
    });
    expect(subject.take('203.0.113.9', T0 + 29_999)).toEqual({
      kind: 'limited',
      retryAfterSeconds: 31,
    });
  });

  it('keeps networks independent, and shares one bucket across an IPv6 /64', () => {
    const subject = limiter();
    takeTimes(subject, '203.0.113.9', 10, T0);
    expect(subject.take('203.0.113.10', T0).kind).toBe('allowed');
    takeTimes(subject, '2001:db8:1:2::1', 5, T0);
    takeTimes(subject, '2001:db8:1:2::ffff', 5, T0);
    expect(subject.take('2001:db8:1:2:aaaa::', T0).kind).toBe('limited');
    expect(subject.take('2001:db8:1:3::1', T0).kind).toBe('allowed');
  });

  it('counts an IPv4-mapped address against the IPv4 bucket', () => {
    const subject = limiter();
    takeTimes(subject, '::ffff:203.0.113.9', 10, T0);
    expect(subject.take('203.0.113.9', T0).kind).toBe('limited');
  });

  it("puts every unreadable address (the Container API's '') in one strict bucket", () => {
    const subject = limiter();
    takeTimes(subject, '', 5, T0);
    takeTimes(subject, 'not-an-ip', 5, T0);
    expect(subject.take('', T0).kind).toBe('limited');
  });

  it('leaves the state unchanged on a refusal: refusals do not push the next token further away', () => {
    const subject = limiter();
    takeTimes(subject, '203.0.113.9', 10, T0);
    for (let second = 0; second < 59; second += 1) {
      expect(subject.take('203.0.113.9', T0 + second * 1_000).kind).toBe('limited');
    }
    expect(subject.take('203.0.113.9', T0 + MINUTE).kind).toBe('allowed');
  });

  it('forgets a network once its bucket would be full again (10 minutes after a full burst)', () => {
    const subject = limiter();
    takeTimes(subject, '203.0.113.9', 10, T0);
    subject.take('198.51.100.1', T0);
    expect(subject.size()).toBe(2);
    subject.take('192.0.2.1', T0 + 10 * MINUTE - 1);
    expect(subject.size()).toBe(2); // 198.51.100.1 refilled after 1 minute; 203.0.113.9 not yet
    subject.take('192.0.2.1', T0 + 10 * MINUTE);
    expect(subject.size()).toBe(1);
  });

  it('evicts the network whose last lookup is oldest when the map is full', () => {
    const subject = limiter({ maxTrackedClients: 2 });
    takeTimes(subject, '203.0.113.1', 10, T0);
    takeTimes(subject, '203.0.113.2', 10, T0 + 1);
    takeTimes(subject, '203.0.113.1', 1, T0 + MINUTE); // .1 used again: .2 is now the oldest
    subject.take('203.0.113.3', T0 + MINUTE + 1);
    expect(subject.size()).toBe(2);
    expect(subject.take('203.0.113.1', T0 + MINUTE + 2).kind).toBe('limited'); // still remembered
    expect(subject.take('203.0.113.2', T0 + MINUTE + 2).kind).toBe('allowed'); // forgotten: a fresh bucket
  });

  it('refuses nonsense options', () => {
    expect(() =>
      createClientRateLimiter({ policy: perMinute(1, 10), maxTrackedClients: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      createClientRateLimiter({ policy: perMinute(1, 0), maxTrackedClients: 1 }),
    ).toThrow(RangeError);
  });

  it('uses a random key when none is given (two limiters do not share buckets by construction)', () => {
    const subject = createClientRateLimiter({ policy: perMinute(1, 1), maxTrackedClients: 10 });
    expect(subject.take('203.0.113.9', T0).kind).toBe('allowed');
    expect(subject.take('203.0.113.9', T0).kind).toBe('limited');
  });
});

describe('what the limiter stores (AC 1: no IP, no network string)', () => {
  /** Records every key set on any Map created while `create` runs and afterwards. */
  function captureMapKeys(
    create: () => ClientRateLimiter,
    use: (subject: ClientRateLimiter) => void,
  ): string[] {
    const keys: string[] = [];
    const originalSet = Map.prototype.set;
    Map.prototype.set = function recordingSet(
      this: Map<unknown, unknown>,
      key: unknown,
      value: unknown,
    ) {
      if (typeof key === 'string') {
        keys.push(key);
      }
      return originalSet.call(this, key, value);
    };
    try {
      use(create());
    } finally {
      Map.prototype.set = originalSet;
    }
    return keys;
  }

  const ADDRESSES = ['203.0.113.9', '::ffff:203.0.113.9', '2001:db8:1:2:3:4:5:6'] as const;

  it('keys buckets by a 22-character base64url HMAC that contains no part of the address or network', () => {
    const keys = captureMapKeys(
      () => limiter(),
      (subject) => {
        for (const address of ADDRESSES) {
          subject.take(address, T0);
        }
      },
    );
    expect(keys).toHaveLength(ADDRESSES.length);
    for (const key of keys) {
      expect(key).toMatch(/^[A-Za-z0-9_-]{22}$/);
      for (const fragment of ['203', '113', '2001', 'db8', '0db8', '::', '/64']) {
        expect(key).not.toContain(fragment);
      }
    }
    // The v4 and mapped-v4 addresses share a network, so they share a key.
    expect(keys[0]).toBe(keys[1]);
  });

  it('hashes one address differently under two keys', () => {
    const [underA] = captureMapKeys(
      () => limiter({ hmacKey: KEY_A }),
      (subject) => void subject.take('203.0.113.9', T0),
    );
    const [underB] = captureMapKeys(
      () => limiter({ hmacKey: KEY_B }),
      (subject) => void subject.take('203.0.113.9', T0),
    );
    expect(underA).toBeDefined();
    expect(underA).not.toBe(underB);
  });
});
