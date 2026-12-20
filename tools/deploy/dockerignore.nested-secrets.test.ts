/**
 * The jobs image runs `COPY packages/ packages/` (M2-10 tester). Docker matches .dockerignore
 * patterns against paths relative to the context root, so `.env` and `.env.*` exclude only the
 * root files; a package-level env file (Astro/Vite load packages/web/.env on their own) needs
 * `**\/.env*`. This test applies the documented matching rules to the committed file.
 */
import { describe, expect, it } from 'vitest';
import { readRepositoryFile } from './deploy-files.js';

/** Docker's pattern language, enough for this file: `**` any depth, `*` within a segment, `?`. */
function patternToRegExp(pattern: string): RegExp {
  const trimmed = pattern.replace(/\/$/, '');
  let source = '';
  for (let index = 0; index < trimmed.length; index += 1) {
    const character = trimmed.charAt(index);
    if (trimmed.startsWith('**/', index)) {
      source += '(?:.*/)?';
      index += 2;
    } else if (character === '*') {
      source += '[^/]*';
    } else if (character === '?') {
      source += '[^/]';
    } else {
      source += character.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  // A directory pattern excludes everything beneath it.
  return new RegExp(`^${source}(?:/.*)?$`);
}

function isExcluded(path: string, patterns: readonly string[]): boolean {
  let excluded = false;
  for (const pattern of patterns) {
    const negated = pattern.startsWith('!');
    if (patternToRegExp(negated ? pattern.slice(1) : pattern).test(path)) {
      excluded = !negated;
    }
  }
  return excluded;
}

const patterns = readRepositoryFile('.dockerignore')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line !== '' && !line.startsWith('#'));

describe('.dockerignore keeps secrets and local state out of the build context', () => {
  it.each([
    '.env',
    '.env.production',
    '.claude/dumps/justus_production-2026-12-19T000000Z.dump',
    '.claude/worktrees/M2-05-read-models/.env',
    '.deploy-local/env/jobs.env',
    '.git/config',
    'packages/web/node_modules/x',
  ])('excludes %s', (path) => {
    expect(isExcluded(path, patterns)).toBe(true);
  });

  it.each([
    'packages/web/.env',
    'packages/web/.env.local',
    'packages/db/.env',
    'packages/ingest/.env.production',
  ])('excludes the package-level env file %s', (path) => {
    expect(isExcluded(path, patterns)).toBe(true);
  });

  it.each(['packages/web/src/pages/index.astro', 'deploy/jobs/entrypoint.sh', 'package.json'])(
    'keeps %s (control for the matcher)',
    (path) => {
      expect(isExcluded(path, patterns)).toBe(false);
    },
  );
});
