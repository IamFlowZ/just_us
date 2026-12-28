import { EnvValidationError } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { MailEnvironmentPartialError } from './errors.js';
import { loadMailEnvironment, MAIL_ENVIRONMENT_VARIABLES } from './mail-environment.js';

const COMPLETE = {
  POSTMARK_SERVER_TOKEN: 'server-token',
  POSTMARK_WEBHOOK_USERNAME: 'postmark',
  POSTMARK_WEBHOOK_PASSWORD: 'webhook-password-long',
  SUBSCRIBE_DATABASE_URL: 'postgres://justus_subscriber:pw@127.0.0.1:5432/justus',
  SUBSCRIBE_FORM_SECRET: 'f'.repeat(32),
} as const;

function problemOf(source: Readonly<Record<string, string>>): string {
  try {
    loadMailEnvironment(source);
  } catch (error) {
    expect(error).toBeInstanceOf(EnvValidationError);
    return String(error);
  }
  throw new Error('expected loadMailEnvironment to throw');
}

describe('loadMailEnvironment', () => {
  it('nothing set, or everything blank: mail is off', () => {
    expect(loadMailEnvironment({})).toBeNull();
    expect(
      loadMailEnvironment(Object.fromEntries(MAIL_ENVIRONMENT_VARIABLES.map((name) => [name, '']))),
    ).toBeNull();
  });

  it('everything set: secrets that do not print', () => {
    const environment = loadMailEnvironment(COMPLETE);
    expect(environment?.POSTMARK_WEBHOOK_PASSWORD.reveal()).toBe('webhook-password-long');
    expect(JSON.stringify(environment)).not.toContain('webhook-password-long');
  });

  it.each(MAIL_ENVIRONMENT_VARIABLES)('everything but %s: an error naming it', (name) => {
    let problem: unknown;
    try {
      loadMailEnvironment({ ...COMPLETE, [name]: '' });
    } catch (error) {
      problem = error;
    }
    expect(problem).toBeInstanceOf(MailEnvironmentPartialError);
    expect(problem).toMatchObject({ code: 'MAIL_ENV_PARTIAL', missingVariables: [name] });
    expect(String(problem)).toContain(name);
  });

  it.each([
    ['SUBSCRIBE_FORM_SECRET', 'f'.repeat(31)],
    ['POSTMARK_WEBHOOK_USERNAME', 'post:mark'],
    ['POSTMARK_WEBHOOK_PASSWORD', 'short'],
    ['POSTMARK_SERVER_TOKEN', 'token with spaces'],
  ])('refuses a bad %s without quoting it', (name, value) => {
    const problem = problemOf({ ...COMPLETE, [name]: value });
    expect(problem).toContain(name);
    expect(problem).not.toContain(value);
  });
});
