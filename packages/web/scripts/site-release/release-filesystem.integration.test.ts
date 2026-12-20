/**
 * The release filesystem edge in a temporary directory (filesystem only; no database): the atomic
 * swap, partial cleanup and the built-file listing.
 */
import { mkdir, mkdtemp, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createNodeReleaseFilesystem, SITE_LAYOUT } from './release-filesystem.js';

const filesystem = createNodeReleaseFilesystem();
const FIRST = '20261219T150000Z-aaaaaaa';
const SECOND = '20261219T160000Z-aaaaaaa';

describe('createNodeReleaseFilesystem', () => {
  let siteRoot = '';

  beforeEach(async () => {
    siteRoot = await mkdtemp(join(tmpdir(), 'just-us-site-'));
  });

  afterEach(async () => {
    await rm(siteRoot, { recursive: true, force: true });
  });

  async function makeRelease(name: string, files: readonly string[]): Promise<string> {
    const directory = join(await filesystem.ensureReleasesDirectory(siteRoot), name);
    for (const file of files) {
      const path = join(directory, file);
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, 'x');
    }
    return directory;
  }

  it('has no current release and no hold on an empty root', async () => {
    expect(await filesystem.readCurrentReleaseName(siteRoot)).toBeUndefined();
    expect(await filesystem.isHeld(siteRoot)).toBe(false);
    expect(await filesystem.listReleaseNames(siteRoot)).toEqual([]);
  });

  it('swaps current with a relative link, and a concurrent reader never sees it missing', async () => {
    await makeRelease(FIRST, ['client/index.html']);
    await makeRelease(SECOND, ['client/index.html']);
    await filesystem.swapCurrent(siteRoot, FIRST);
    expect(await readlink(join(siteRoot, 'current'))).toBe(join('releases', FIRST));

    let stop = false;
    let reads = 0;
    const missing: unknown[] = [];
    const reader = (async () => {
      while (!stop) {
        try {
          await readlink(join(siteRoot, 'current'));
          reads += 1;
        } catch (error) {
          missing.push(error);
        }
      }
    })();
    for (let swap = 0; swap < 200; swap += 1) {
      await filesystem.swapCurrent(siteRoot, swap % 2 === 0 ? SECOND : FIRST);
    }
    stop = true;
    await reader;
    expect(missing).toEqual([]);
    expect(reads).toBeGreaterThan(0);
    expect(await filesystem.readCurrentReleaseName(siteRoot)).toBe(FIRST);
  });

  it('removes leftover partial directories and nothing else', async () => {
    await makeRelease(FIRST, ['client/index.html']);
    await makeRelease(`${SECOND}.partial`, ['client/index.html']);
    expect(await filesystem.removePartialReleases(siteRoot)).toEqual([`${SECOND}.partial`]);
    expect(await filesystem.listReleaseNames(siteRoot)).toEqual([FIRST]);
  });

  it('lists HTML files relative to client/ and finds the server entry', async () => {
    const directory = await makeRelease(FIRST, [
      'client/index.html',
      'client/404.html',
      'client/lookup/index.html',
      'client/_astro/a.css',
      'server/entry.mjs',
    ]);
    expect(await filesystem.listBuiltRelease(directory)).toEqual({
      htmlPaths: ['404.html', 'index.html', 'lookup/index.html'],
      hasServerEntry: true,
    });
    expect(await filesystem.listBuiltRelease(join(siteRoot, 'nowhere'))).toEqual({
      htmlPaths: [],
      hasServerEntry: false,
    });
  });

  it('reads HOLD', async () => {
    await writeFile(join(siteRoot, SITE_LAYOUT.holdFile), '');
    expect(await filesystem.isHeld(siteRoot)).toBe(true);
  });
});
