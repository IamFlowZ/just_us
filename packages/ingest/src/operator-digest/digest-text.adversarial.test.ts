/**
 * Tester's attacks on the digest's free-text rules (M2-26 AC 2). Every address, IP, key and token here
 * is invented.
 */
import { describe, expect, it } from 'vitest';
import { toDigestText, toReferrerHost, toUnitName } from './digest-text.js';

const POSTMARK_STYLE_TOKEN = '0f8fad5b-d9cb-469f-a165-70867728950e';
const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

describe('toDigestText under attack', () => {
  it.each([
    'Location: /lookup/results?address=1%20Nonexistent%20Fixture%20Way&zip=46999',
    'Location: https://example.com/lookup/results?address=1+Nonexistent+Fixture+Way&q=203.0.113.9',
    'Location: /lookup/results?address=1%252520Nonexistent%252520Fixture%252520Way',
    'failed (exit-code 1) for 1 Nonexistent Fixture Way, Nowhere, IN 46999',
    '１ Nonexistent Fixture Way',
    '1​ Nonexistent­ Fixture‮ Way',
    '1 Nonexistent Fixture\r\n\tWay',
    '1_nonexistent_fixture_way',
  ])('removes the street from %j', (input) => {
    const text = toDigestText(input, 200);
    expect(squash(text)).not.toContain('nonexistent');
    expect(squash(text)).not.toContain('46999');
    expect(squash(text)).not.toContain('2030113');
  });

  it.each([
    `X-Postmark-Server-Token: ${POSTMARK_STYLE_TOKEN}`,
    `Postmark refused ${POSTMARK_STYLE_TOKEN} today`,
    `?api_key=${POSTMARK_STYLE_TOKEN}&format=json`,
    `Authorization: Bearer ${POSTMARK_STYLE_TOKEN}`,
    `Authorization: Token ${POSTMARK_STYLE_TOKEN}`,
  ])('removes the token from %j', (input) => {
    expect(toDigestText(input, 200)).not.toContain('70867728950e');
  });

  // DEFECT (minor): a letter from another alphabet becomes '?' and splits the pattern, so the rest of the
  // address is printed.
  it.each(['1 Nonexistent Fixture Wаy', '1 Nоnexistent Fixture Way'])(
    'does not print an address spelled with a look-alike letter: %j',
    (input) => {
      expect(toDigestText(input, 200)).toBe('[removed]');
    },
  );

  it('leaves our own unit failure sentence whole', () => {
    const sentence =
      'just-us-ingest-indiana-full.service failed (timeout 15); see just-us-logs --unit ingest-indiana-full';
    expect(toDigestText(sentence, 200)).toBe(sentence);
  });
});

describe('visitor-controlled and root-controlled names', () => {
  // DEFECT (minor, AC 2): M2-25's host rule refuses `1-nonexistent-...` but not the same words joined by
  // dots, and the referrer is the one free text a visitor controls.
  it('does not print a street address forged as a dotted hostname', () => {
    expect(toReferrerHost('1.nonexistent.fixture.way', new Set())).toBeNull();
  });

  it.each(['203.0.113.7', '203-0-113-7.example.com', '46999.example.com', 'a.example.com/?q=1'])(
    'refuses the referrer %j',
    (host) => {
      expect(toReferrerHost(host, new Set())).toBeNull();
    },
  );

  it.each([
    'sshd.service',
    'just-us-web.container',
    'just-us-203.0.113.7.service',
    'just-us-46999.service',
    'just-us-dump.service extra',
    'just-us-dump.service\n1 Nonexistent Fixture Way',
    'just-us-someone@example.com.service',
  ])('prints [removed] for the unit %j', (unit) => {
    expect(toUnitName(unit, 58)).toBe('[removed]');
  });
});
