import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EnvValidationError, loadEnvironment } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { mailJobEnvironmentSchema } from './mail-job-environment.js';
import { MAIL_COMMANDS, parseMailCommand } from './run-mail-command.js';

const EMAIL = 'resident@example.invalid';
const SOURCE_DIRECTORY = fileURLToPath(new URL('..', import.meta.url));
const DATABASE_URL = 'postgres://u:p@localhost:5433/unused_test';

describe('parseMailCommand', () => {
  it.each(MAIL_COMMANDS)('%s', (word) => {
    expect(parseMailCommand([word])).toBe(word);
  });

  it.each([[[]], [['other']], [['subscriber-delete', EMAIL]], [['sends-reconcile', '--help']]])(
    'refuses %j',
    (argv) => {
      expect(parseMailCommand(argv)).toBeNull();
    },
  );
});

it('the CLI refuses an address as an argument, without repeating it', () => {
  const run = spawnSync(
    process.execPath,
    [
      '--conditions=development',
      '--import',
      'tsx',
      join(SOURCE_DIRECTORY, 'cli.ts'),
      'subscriber-delete',
      EMAIL,
    ],
    { encoding: 'utf8', env: { PATH: process.env['PATH'] } },
  );
  expect(run.status).toBe(2);
  expect(run.stderr).toContain('usage:');
  expect(`${run.stdout}${run.stderr}`).not.toContain(EMAIL);
});

describe('mailJobEnvironmentSchema', () => {
  it('reads blank values as unset: mail is off', () => {
    const environment = loadEnvironment(mailJobEnvironmentSchema, {
      DATABASE_URL,
      POSTMARK_SERVER_TOKEN: '',
      POSTMARK_BROADCAST_STREAM: '',
    });
    expect(environment.POSTMARK_SERVER_TOKEN).toBeUndefined();
    expect(environment.POSTMARK_BROADCAST_STREAM).toBe('broadcast');
  });

  it.each([
    [undefined, false],
    ['', false],
    ['false', false],
    ['true', true],
  ])('POSTMARK_SEARCH_VERIFIED %j means %s', (value, isVerified) => {
    const environment = loadEnvironment(mailJobEnvironmentSchema, {
      DATABASE_URL,
      POSTMARK_SEARCH_VERIFIED: value,
    });
    expect(environment.POSTMARK_SEARCH_VERIFIED).toBe(isVerified);
  });

  it('refuses another word for POSTMARK_SEARCH_VERIFIED', () => {
    expect(() =>
      loadEnvironment(mailJobEnvironmentSchema, { DATABASE_URL, POSTMARK_SEARCH_VERIFIED: 'yes' }),
    ).toThrow(EnvValidationError);
  });

  it('refuses a token with a line break, without quoting it', () => {
    const load = () =>
      loadEnvironment(mailJobEnvironmentSchema, {
        DATABASE_URL,
        POSTMARK_SERVER_TOKEN: 'secret-part\nmore',
      });
    expect(load).toThrow(EnvValidationError);
    expect(load).not.toThrow(/secret-part/);
  });
});

it('only the purge and the account deletion delete subscriber data', () => {
  const deleting = readdirSync(SOURCE_DIRECTORY, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts'))
    .filter((path) =>
      /\.delete\(\s*(?:subscribers|magicLinkTokens|sends)|delete from/i.test(
        readFileSync(join(SOURCE_DIRECTORY, path), 'utf8'),
      ),
    )
    .toSorted();
  expect(deleting).toEqual([
    'subscribers/delete-subscriber.ts',
    'subscribers/purge-subscribers.ts',
  ]);
});
