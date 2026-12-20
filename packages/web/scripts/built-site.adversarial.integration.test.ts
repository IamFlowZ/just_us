/**
 * M2-16 tester: the directory-backed BuiltSite under filesystem abuse. Touches the filesystem and
 * child processes only; needs no database.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { iterateBuiltPages, listBuiltPagePaths, readBuiltSite, readText } from './built-site.js';

const execFileAsync = promisify(execFile);
const WEB_PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const MIB = 1024 * 1024;

let directory = '';
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'built-site-adversarial-'));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('readBuiltSite listing versus reading', () => {
  it('lists nested files with forward-slash paths in sorted order', async () => {
    await mkdir(join(directory, 'b', 'c'), { recursive: true });
    await writeFile(join(directory, 'b', 'c', 'index.html'), 'x');
    await writeFile(join(directory, 'a.html'), 'x');
    const site = await readBuiltSite(directory);
    expect([...site.files.keys()]).toEqual(['a.html', 'b/c/index.html']);
  });

  it('fails loudly, naming the file, when a listed page is deleted before it is read', async () => {
    await writeFile(join(directory, 'a.html'), '<p>a</p>');
    await writeFile(join(directory, 'b.html'), '<p>b</p>');
    const site = await readBuiltSite(directory);
    await unlink(join(directory, 'b.html'));
    const pages = iterateBuiltPages(site);
    expect(pages.next().value?.relativePath).toBe('a.html');
    expect(() => pages.next()).toThrow(/b\.html/);
  });

  it('reads the replacement when a file is replaced after listing (no stale copy)', async () => {
    await writeFile(join(directory, 'a.html'), 'old');
    const site = await readBuiltSite(directory);
    await writeFile(join(directory, 'a.html'), 'new');
    expect(readText(site, 'a.html')).toBe('new');
  });

  it('does not list a file that appears after the listing', async () => {
    await writeFile(join(directory, 'a.html'), 'x');
    const site = await readBuiltSite(directory);
    await writeFile(join(directory, 'late.html'), 'x');
    expect(site.files.has('late.html')).toBe(false);
    expect(site.files.get('late.html')).toBeUndefined();
    expect(listBuiltPagePaths(site)).toEqual(['a.html']);
  });

  it('skips symlinks exactly as the previous reader did (Dirent.isFile is false for a link)', async () => {
    await writeFile(join(directory, 'real.html'), 'x');
    await symlink(join(directory, 'real.html'), join(directory, 'link.html'));
    await mkdir(join(directory, 'sub'));
    await symlink(directory, join(directory, 'sub', 'loop'));
    const site = await readBuiltSite(directory);
    expect([...site.files.keys()]).toEqual(['real.html']);
  });

  it('treats a directory named like a page as a directory, not a page', async () => {
    await mkdir(join(directory, 'trap.html'));
    await writeFile(join(directory, 'trap.html', 'index.html'), 'x');
    const site = await readBuiltSite(directory);
    expect(listBuiltPagePaths(site)).toEqual(['trap.html/index.html']);
    expect(site.files.has('trap.html')).toBe(false);
  });

  it('lists an empty directory as an empty site', async () => {
    const site = await readBuiltSite(directory);
    expect(site.files.size).toBe(0);
    expect([...iterateBuiltPages(site)]).toEqual([]);
  });

  it('rejects a missing dist directory', async () => {
    await expect(readBuiltSite(join(directory, 'nope'))).rejects.toThrow();
  });

  it('supports the whole ReadonlyMap surface consistently', async () => {
    await writeFile(join(directory, 'a.css'), 'aa');
    await writeFile(join(directory, 'b.html'), 'bbb');
    const { files } = await readBuiltSite(directory);
    expect(files.size).toBe(2);
    expect([...files.entries()].map(([k, v]) => [k, v.byteLength])).toEqual([
      ['a.css', 2],
      ['b.html', 3],
    ]);
    expect([...files.values()].map((v) => v.byteLength)).toEqual([2, 3]);
    const seen: string[] = [];
    files.forEach((_value, key) => {
      seen.push(key);
    });
    expect(seen).toEqual(['a.css', 'b.html']);
    expect([...files].length).toBe(2);
    expect(files.get('missing')).toBeUndefined();
  });

  it('hands out a copy: mutating returned bytes does not corrupt a later read of a page', async () => {
    await writeFile(join(directory, 'a.html'), 'abc');
    const { files } = await readBuiltSite(directory);
    const first = files.get('a.html');
    first?.fill(0);
    expect(new TextDecoder().decode(files.get('a.html'))).toBe('abc');
  });
});

describe('asset cache budget (64 MiB)', () => {
  it('caches assets up to exactly 64 MiB in total and not one byte beyond; never caches pages', async () => {
    await writeFile(join(directory, 'a.js'), Buffer.alloc(32 * MIB, 97));
    await writeFile(join(directory, 'b.js'), Buffer.alloc(32 * MIB, 98));
    await writeFile(join(directory, 'c.js'), Buffer.alloc(1, 99));
    await writeFile(join(directory, 'p.html'), 'page');
    const { files } = await readBuiltSite(directory);
    // Object.is on a boolean: a failing toBe would try to diff 32 MiB buffers.
    const sameInstance = (name: string): boolean => Object.is(files.get(name), files.get(name));
    expect(sameInstance('a.js')).toBe(true);
    expect(sameInstance('b.js')).toBe(true);
    expect(sameInstance('c.js')).toBe(false);
    expect(files.get('c.js')?.byteLength).toBe(1);
    expect(sameInstance('p.html')).toBe(false);
  });

  it('keeps serving correct bytes for an asset too large to cache', async () => {
    await writeFile(join(directory, 'big.js'), Buffer.alloc(65 * MIB, 120));
    const { files } = await readBuiltSite(directory);
    expect(files.get('big.js')?.byteLength).toBe(65 * MIB);
    expect(Object.is(files.get('big.js'), files.get('big.js'))).toBe(false);
  });
});

describe('pages are not retained while iterating', () => {
  it('holds flat heap and external memory over 2,000 pages of 50 KiB', async () => {
    const body = 'x'.repeat(50 * 1024);
    await Promise.all(
      Array.from({ length: 2_000 }, async (_, index) => {
        const pageDirectory = join(directory, 'bills', `b${index}`);
        await mkdir(pageDirectory, { recursive: true });
        await writeFile(join(pageDirectory, 'index.html'), `<p>${body}${index}</p>`);
      }),
    );
    const script = `
      import { readBuiltSite, iterateBuiltPages } from ${JSON.stringify(join(WEB_PACKAGE_ROOT, 'scripts', 'built-site.ts'))};
      const used = () => { global.gc(); const m = process.memoryUsage(); return m.heapUsed + m.arrayBuffers; };
      const site = await readBuiltSite(${JSON.stringify(directory)});
      const before = used();
      let count = 0; let maxLength = 0; let peakGrowth = 0;
      for (const page of iterateBuiltPages(site)) {
        count += 1; maxLength = Math.max(maxLength, page.html.length);
        if (count % 250 === 0) peakGrowth = Math.max(peakGrowth, used() - before);
      }
      console.log(JSON.stringify({ count, maxLength, peakGrowth }));
    `;
    const { NODE_OPTIONS: _ignored, ...environment } = process.env;
    const { stdout } = await execFileAsync(
      process.execPath,
      [
        '--expose-gc',
        '--conditions=development',
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        script,
      ],
      { cwd: WEB_PACKAGE_ROOT, env: environment, timeout: 120_000 },
    );
    const result = JSON.parse(stdout.trim()) as {
      count: number;
      maxLength: number;
      peakGrowth: number;
    };
    expect(result.count).toBe(2_000);
    // 2,000 pages x 50 KiB = ~100 MB if retained; allow 20 MB of slack.
    expect(result.peakGrowth).toBeLessThan(20 * MIB);
  }, 150_000);
});
