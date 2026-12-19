/**
 * Pure: which network a client address belongs to, for the per-client rate limit. One household
 * usually holds one IPv4 address or one IPv6 /64, so a /64 shares a bucket.
 */
import { isIPv4, isIPv6 } from 'node:net';

/** Every client whose address cannot be read shares this one strict bucket ('' under the Container API). */
export const UNKNOWN_CLIENT_NETWORK = 'unknown' as const;

const HEXTETS_PER_ADDRESS = 8;
const HEXTETS_PER_SLASH_64 = 4;
const HEXTET_DIGITS = 4;
const HEXTET_RADIX = 16;
const BITS_PER_OCTET = 8;
const OCTET_MASK = 0xff;
/** ::ffff:a.b.c.d — the first 80 bits zero, then 16 one bits. */
const IPV4_MAPPED_MARKER = 0xffff;
const IPV4_MAPPED_MARKER_INDEX = 5;

/** '203.0.113.9' → [0xcb00, 0x7109]. */
function ipv4ToHextets(ipv4: string): readonly [number, number] {
  const [a = 0, b = 0, c = 0, d = 0] = ipv4.split('.').map(Number);
  return [(a << BITS_PER_OCTET) | b, (c << BITS_PER_OCTET) | d];
}

function hextetsToIpv4(high: number, low: number): string {
  return [high >> BITS_PER_OCTET, high & OCTET_MASK, low >> BITS_PER_OCTET, low & OCTET_MASK].join(
    '.',
  );
}

function parseGroups(text: string): readonly number[] {
  if (text === '') {
    return [];
  }
  return text
    .split(':')
    .flatMap((group) =>
      group.includes('.') ? ipv4ToHextets(group) : [Number.parseInt(group, HEXTET_RADIX)],
    );
}

/** A valid IPv6 address (zone removed) → its eight hextets. */
function expandIpv6(address: string): readonly number[] {
  const [head = '', tail] = address.split('::');
  const headGroups = parseGroups(head);
  if (tail === undefined) {
    return headGroups;
  }
  const tailGroups = parseGroups(tail);
  const zeros = new Array<number>(HEXTETS_PER_ADDRESS - headGroups.length - tailGroups.length).fill(
    0,
  );
  return [...headGroups, ...zeros, ...tailGroups];
}

/**
 * '203.0.113.9' → '203.0.113.9'; '::ffff:203.0.113.9' → '203.0.113.9';
 * '2001:db8:1:2:3:4:5:6' → '2001:0db8:0001:0002::/64'. Anything else → UNKNOWN_CLIENT_NETWORK.
 */
export function toClientNetwork(clientAddress: string): string {
  if (isIPv4(clientAddress)) {
    return clientAddress;
  }
  if (!isIPv6(clientAddress)) {
    return UNKNOWN_CLIENT_NETWORK;
  }
  const [withoutZone = ''] = clientAddress.split('%');
  const hextets = expandIpv6(withoutZone);
  const isIpv4Mapped =
    hextets.slice(0, IPV4_MAPPED_MARKER_INDEX).every((hextet) => hextet === 0) &&
    hextets[IPV4_MAPPED_MARKER_INDEX] === IPV4_MAPPED_MARKER;
  if (isIpv4Mapped) {
    return hextetsToIpv4(hextets[6] ?? 0, hextets[7] ?? 0);
  }
  const prefix = hextets
    .slice(0, HEXTETS_PER_SLASH_64)
    .map((hextet) => hextet.toString(HEXTET_RADIX).padStart(HEXTET_DIGITS, '0'))
    .join(':');
  return `${prefix}::/64`;
}

/** The loopback networks: 127.0.0.0/8 and ::1 (what every client looks like behind a local proxy). */
export function isLoopbackClientAddress(clientAddress: string): boolean {
  const network = toClientNetwork(clientAddress);
  if (network.startsWith('127.')) {
    return true;
  }
  return (
    isIPv6(clientAddress) &&
    expandIpv6(clientAddress.split('%')[0] ?? '').join(',') === '0,0,0,0,0,0,0,1'
  );
}

/**
 * Astro.clientAddress, or '' when Astro cannot tell (it throws then: under the Container API, or an
 * adapter without the address). '' maps to UNKNOWN_CLIENT_NETWORK, the one strict shared bucket. The
 * route must not throw before handleLookupRequest runs: the adapter would print the request URL,
 * query included, to the console.
 */
export function readClientAddress(read: () => string): string {
  try {
    return read();
  } catch {
    return '';
  }
}
