/** The directory reader over a real temporary directory (no database, no network). */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openRolledLogDirectory } from './rolled-log-directory.js';

const FIRST = 'access-2026-12-28T00-00-00.001-time.log';
const SECOND = 'access-2026-12-28T14-24-09.953-size.log';
const THIRD = 'access-2026-12-29T00-00-00.002-time.log';

let path = '';
beforeEach(() => {
  path = mkdtempSync(join(tmpdir(), 'rolled-logs-'));
});
afterEach(() => {
  rmSync(path, { recursive: true, force: true });
});

async function collect(lines: AsyncIterable<string>): Promise<readonly string[]> {
  const collected: string[] = [];
  for await (const line of lines) {
    collected.push(line);
  }
  return collected;
}

describe('openRolledLogDirectory', () => {
  it('lists rolled files oldest first; no live log, other names, directories or symlinks', async () => {
    for (const name of [THIRD, FIRST, SECOND, 'access.log', 'access-notes.log', `${FIRST}.gz`]) {
      writeFileSync(join(path, name), '');
    }
    mkdirSync(join(path, 'access-2026-12-30T00-00-00.000-time.log'));
    symlinkSync('/etc/hosts', join(path, 'access-2026-12-31T00-00-00.000-time.log'));
    expect(await openRolledLogDirectory(path).listFiles()).toEqual([FIRST, SECOND, THIRD]);
  });

  it('reads lines across stream chunks, with and without a final newline', async () => {
    const long = Array.from({ length: 5_000 }, (_, index) => `line ${index} é`);
    writeFileSync(join(path, FIRST), `${long.join('\n')}\n`);
    writeFileSync(join(path, SECOND), 'one\ntwo');
    writeFileSync(join(path, THIRD), '');
    const directory = openRolledLogDirectory(path);
    expect(await collect(directory.readLines(FIRST))).toEqual(long);
    expect(await collect(directory.readLines(SECOND))).toEqual(['one', 'two']);
    expect(await collect(directory.readLines(THIRD))).toEqual([]);
  });

  it('a missing file rejects instead of reading as empty', async () => {
    await expect(collect(openRolledLogDirectory(path).readLines(FIRST))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('refuses names that are not rolled logs, so it can never leave the directory', () => {
    const directory = openRolledLogDirectory(path);
    expect(() => directory.deleteFile('../access.log')).toThrow(RangeError);
    expect(() => directory.readLines('access.log')).toThrow(RangeError);
  });
});
