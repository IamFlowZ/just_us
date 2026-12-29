import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STATEHOUSE_LEGISLATORS } from '../../testing/lookup-test-data.js';
import { MailEnvironmentPartialError } from '../errors.js';
import { UNSET_SITE_ORIGIN } from '../site-origin.js';
import { toDistrictSelection } from './district-selection.js';
import { createSubscribeServices, offerSubscription } from './subscribe-services.js';

const ORIGIN = 'https://site.example.invalid';
const WEB = { WEB_DATABASE_URL: 'postgres://reader:x@localhost:5433/none', LOG_LEVEL: 'silent' };
const MAIL = {
  POSTMARK_SERVER_TOKEN: 'test-server-token-not-real',
  POSTMARK_WEBHOOK_USERNAME: 'postmark',
  POSTMARK_WEBHOOK_PASSWORD: 'webhook-password-of-this-test',
  SUBSCRIBE_DATABASE_URL: 'postgres://writer:x@localhost:5433/none',
  SUBSCRIBE_FORM_SECRET: 'form-secret-of-this-test-0123456789',
};
const SELECTION = toDistrictSelection(STATEHOUSE_LEGISLATORS);
const NOW = Date.parse('2026-12-28T12:00:00Z');

describe('createSubscribeServices', () => {
  beforeEach(() => void vi.stubGlobal('__DIGEST_SIGNUP_OPEN__', true));
  afterEach(() => void vi.unstubAllGlobals());

  it('has mail, and so a form, when every variable and the origin are set', () => {
    const services = createSubscribeServices(ORIGIN, { ...WEB, ...MAIL });
    expect(services.mail?.siteOrigin).toBe(ORIGIN);
    expect(offerSubscription(services, SELECTION, NOW)).toMatch(/^v1\./);
  });

  it.each([
    ['no mail variable is set', ORIGIN, WEB],
    [
      'the build has no SITE_ORIGIN: its links would be dead',
      UNSET_SITE_ORIGIN,
      { ...WEB, ...MAIL },
    ],
  ] as const)('has no mail and no form when %s', (_label, origin, source) => {
    const services = createSubscribeServices(origin, source);
    expect(services.mail).toBeNull();
    expect(offerSubscription(services, SELECTION, NOW)).toBeNull();
  });

  it('has mail for the link pages but no form while sign-up is closed', () => {
    vi.unstubAllGlobals();
    const services = createSubscribeServices(ORIGIN, { ...WEB, ...MAIL });
    expect(services.isSignupOpen).toBe(false);
    expect(services.mail).not.toBeNull();
    expect(offerSubscription(services, SELECTION, NOW)).toBeNull();
  });

  it('refuses a half-set environment', () => {
    const { SUBSCRIBE_FORM_SECRET: _omitted, ...half } = MAIL;
    expect(() => createSubscribeServices(ORIGIN, { ...WEB, ...half })).toThrow(
      MailEnvironmentPartialError,
    );
  });
});
