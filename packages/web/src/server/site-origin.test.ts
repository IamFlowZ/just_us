import { hasErrorCode } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { WEB_ERROR_CODES } from './errors.js';
import { siteConfiguration } from './site-configuration.js';
import { resolveSiteConfiguration, UNSET_SITE_ORIGIN } from './site-origin.js';

const EC2_ORIGIN = 'https://ec2-3-14-15-92.us-east-2.compute.amazonaws.com';

function problemOf(value: string): string {
  try {
    siteConfiguration(value);
  } catch (error) {
    expect(hasErrorCode(error, WEB_ERROR_CODES.WEB_SITE_ORIGIN_INVALID)).toBe(true);
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error(`expected siteConfiguration(${value}) to throw`);
}

describe('siteConfiguration', () => {
  it.each([undefined, '', '   '])(
    'unset (%j) → example.invalid and no allowed domains',
    (value) => {
      expect(siteConfiguration(value)).toEqual({ site: UNSET_SITE_ORIGIN, allowedDomains: [] });
    },
  );

  it('an EC2 public DNS origin → that site and one https entry', () => {
    expect(siteConfiguration(EC2_ORIGIN)).toEqual({
      site: EC2_ORIGIN,
      allowedDomains: [
        { hostname: 'ec2-3-14-15-92.us-east-2.compute.amazonaws.com', protocol: 'https' },
      ],
    });
  });

  it('accepts and drops one trailing slash', () => {
    expect(siteConfiguration('https://staging.example.org/').site).toBe(
      'https://staging.example.org',
    );
  });

  it.each([
    ['http://staging.example.org', 'https URL'],
    ['https://staging.example.org/path', 'no path'],
    ['https://staging.example.org:8443', 'port'],
    ['https://staging.example.org:443', 'port'],
    ['https://staging.example.org?x=1', 'query'],
    ['https://staging.example.org/#top', 'query or fragment'],
    ['https://user:pw@staging.example.org', 'credentials'],
    ['https://localhost', 'domain name'],
    ['https://127.0.0.1', 'domain name'],
    ['https://staging.example.org.evil/..', 'path'],
    ['https://bad_host!.example.org', 'https URL'],
    ['not a url', 'https URL'],
  ])('%s → WEB_SITE_ORIGIN_INVALID (%s)', (value, problem) => {
    expect(problemOf(value)).toContain(problem);
  });
});

describe('resolveSiteConfiguration (the config-load form)', () => {
  it('returns invalid with the problem instead of throwing', () => {
    expect(resolveSiteConfiguration('http://staging.example.org')).toEqual({
      kind: 'invalid',
      value: 'http://staging.example.org',
      problem: 'it must be an https URL whose host is a domain name',
    });
  });
});
