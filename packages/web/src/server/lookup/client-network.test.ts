import { describe, expect, it } from 'vitest';
import {
  isLoopbackClientAddress,
  readClientAddress,
  toClientNetwork,
  UNKNOWN_CLIENT_NETWORK,
} from './client-network.js';

describe('toClientNetwork', () => {
  it('keeps an IPv4 address whole (one household, one address)', () => {
    expect(toClientNetwork('203.0.113.9')).toBe('203.0.113.9');
  });

  it('unwraps an IPv4-mapped IPv6 address, dotted or hex', () => {
    expect(toClientNetwork('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(toClientNetwork('::ffff:cb00:7109')).toBe('203.0.113.9');
  });

  it('reduces IPv6 to its /64, expanded and zero-padded', () => {
    expect(toClientNetwork('2001:db8:1:2:3:4:5:6')).toBe('2001:0db8:0001:0002::/64');
    expect(toClientNetwork('2001:db8:1:2::9')).toBe('2001:0db8:0001:0002::/64');
    expect(toClientNetwork('2001:DB8:1:2:ffff::1')).toBe('2001:0db8:0001:0002::/64');
    expect(toClientNetwork('2001:db8::')).toBe('2001:0db8:0000:0000::/64');
    expect(toClientNetwork('fe80::1%eth0')).toBe('fe80:0000:0000:0000::/64');
  });

  it('puts two addresses of one /64 in one network and neighbours in another', () => {
    expect(toClientNetwork('2001:db8:1:2::a')).toBe(
      toClientNetwork('2001:db8:1:2:ffff:ffff:ffff:ffff'),
    );
    expect(toClientNetwork('2001:db8:1:2::a')).not.toBe(toClientNetwork('2001:db8:1:3::a'));
  });

  it('maps anything unreadable to one shared network', () => {
    for (const input of [
      '',
      'localhost',
      '203.0.113',
      '203.0.113.256',
      '::ffff:zz',
      'unknown',
      ' 203.0.113.9',
    ]) {
      expect(toClientNetwork(input), input).toBe(UNKNOWN_CLIENT_NETWORK);
    }
  });
});

describe('isLoopbackClientAddress', () => {
  it('recognises IPv4 loopback, mapped loopback and ::1', () => {
    expect(isLoopbackClientAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackClientAddress('127.10.0.1')).toBe(true);
    expect(isLoopbackClientAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackClientAddress('::1')).toBe(true);
  });

  it('is false for everything else', () => {
    for (const input of ['203.0.113.9', '2001:db8::1', '::', '', 'unknown']) {
      expect(isLoopbackClientAddress(input), input).toBe(false);
    }
  });
});

describe('readClientAddress', () => {
  it('passes the address through, and turns a throw into the unknown client', () => {
    expect(readClientAddress(() => '203.0.113.9')).toBe('203.0.113.9');
    const unknown = readClientAddress(() => {
      throw new Error('clientAddress is not available');
    });
    expect(unknown).toBe('');
    expect(toClientNetwork(unknown)).toBe(UNKNOWN_CLIENT_NETWORK);
  });
});
