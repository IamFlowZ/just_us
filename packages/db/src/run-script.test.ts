import { EnvValidationError, JustUsError } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { DatabaseConfigurationError, DatabaseResetRefusedError } from './errors.js';
import { formatScriptError } from './run-script.js';

describe('formatScriptError', () => {
  it('prints a DbError as one CODE: message line', () => {
    expect(formatScriptError(new DatabaseConfigurationError('DATABASE_URL is not set.'))).toBe(
      'DB_CONFIGURATION: DATABASE_URL is not set.',
    );
  });

  it('lists every cause of an AggregateError, numbered and indented', () => {
    const formatted = formatScriptError(
      new AggregateError(
        [new DatabaseConfigurationError('bad url'), new Error('connection terminated')],
        'Migration failed and unlocking failed too',
      ),
    );
    const lines = formatted.split('\n');

    expect(lines[0]).toBe('AggregateError: Migration failed and unlocking failed too');
    expect(lines[1]).toBe('  1. DB_CONFIGURATION: bad url');
    expect(lines[2]).toBe('  2. Error: connection terminated');
    expect(lines.slice(3).every((line) => line.startsWith('    '))).toBe(true);
  });

  it('indents nested AggregateErrors one level deeper', () => {
    const formatted = formatScriptError(
      new AggregateError([new AggregateError([new DatabaseConfigurationError('inner')], 'middle')]),
    );

    expect(formatted.split('\n')).toEqual([
      'AggregateError',
      '  1. AggregateError: middle',
      '    1. DB_CONFIGURATION: inner',
    ]);
  });

  it('prints any JustUsError, not only a DbError, as CODE: message (EnvValidationError from loadEnv)', () => {
    const formatted = formatScriptError(
      new EnvValidationError([{ variable: 'DATABASE_URL', problem: 'missing' }]),
    );

    expect(formatted.split('\n')).toEqual([
      'ENV_INVALID: Invalid environment (1 problem). Copy .env.example to .env and fill in:',
      '  - DATABASE_URL: missing',
    ]);
    expect(formatScriptError(new JustUsError({ code: 'GEO_EXAMPLE', message: 'm' }))).toBe(
      'GEO_EXAMPLE: m',
    );
  });

  it('prints a refusal as one CODE: message line, without a stack', () => {
    const formatted = formatScriptError(
      new DatabaseResetRefusedError('remote-host', 'DATABASE_URL', 'db.example.com:5432/justus'),
    );

    expect(formatted).toMatch(/^DB_RESET_REFUSED: Refusing to reset DATABASE_URL /);
    expect(formatted).not.toMatch(/\n\s+at /);
  });

  it('prints other errors with their stack, and strings as they are', () => {
    expect(formatScriptError(new Error('boom'))).toMatch(/^Error: boom\n\s+at /);
    expect(formatScriptError('plain failure')).toBe('plain failure');
  });
});
