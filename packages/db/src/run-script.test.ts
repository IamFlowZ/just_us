import { describe, expect, it } from 'vitest';
import { DatabaseConfigurationError } from './errors.js';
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

  it('prints other errors with their stack, and strings as they are', () => {
    expect(formatScriptError(new Error('boom'))).toMatch(/^Error: boom\n\s+at /);
    expect(formatScriptError('plain failure')).toBe('plain failure');
  });
});
