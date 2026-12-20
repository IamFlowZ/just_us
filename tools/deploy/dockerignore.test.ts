import { describe, expect, it } from 'vitest';
import { readRepositoryFile } from './deploy-files.js';

const entries = readRepositoryFile('.dockerignore')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line !== '' && !line.startsWith('#'));

describe('.dockerignore (M2-10 §2)', () => {
  it.each(['.env', '.env.*', '.claude/', '**/node_modules', '**/dist', '.git', '.deploy-local/'])(
    'excludes %s',
    (entry) => {
      expect(entries).toContain(entry);
    },
  );

  it('never re-includes an env file', () => {
    expect(entries.filter((entry) => entry.startsWith('!'))).toEqual([]);
  });
});
