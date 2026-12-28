/**
 * M2-29 tester: one real `astro build` of the read-model scenario on a non-default SITE_ORIGIN, then
 * the acceptance criteria read straight off the built files (the tag table of design §3.2 written out
 * here, not taken from the implementation), check-share-assets attacked with damaged copies of that
 * build, the built server's results page, and builds that SITE_ORIGIN must stop.
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { seedAll } from '@just-us/db';
import { useFreshTestDatabase } from '@just-us/db/testing';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type BuiltSite,
  listBuiltPagePaths,
  readBuiltSite,
  readText,
} from '../scripts/built-site.js';
import { checkShareAssets, SHARE_ASSET_CHECKS } from '../scripts/check-share-assets.js';
import { insertReadModelScenario } from './testing/read-model-scenario.js';
import {
  createTestWebLoginRole,
  dropTestWebLoginRole,
  perProcessTestWebLoginRole,
} from './testing/web-login-role-for-tests.js';

const execFileAsync = promisify(execFile);
const WEB_PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const REPOSITORY_ROOT = join(WEB_PACKAGE_ROOT, '../..');
const ASTRO_CLI = join(
  dirname(fileURLToPath(import.meta.resolve('astro/package.json'))),
  'bin',
  'astro.mjs',
);
const BUILDS_DIRECTORY = join(WEB_PACKAGE_ROOT, '.integration-builds');
const ORIGIN = 'https://preview.example.org';
const BUILD_TIMEOUT_MILLIS = 180_000;
const ROLE = perProcessTestWebLoginRole('justus_web_m2_29_qa', 'integration-only-password-29qa');

interface PageTypeExpectation {
  readonly matches: RegExp;
  readonly fileStem: string;
  readonly openGraphType: 'website' | 'article';
}

/** Design §3.1: the card and og:type of each of the nine page types, by built file. */
const PAGE_TYPE_EXPECTATIONS: readonly PageTypeExpectation[] = [
  { matches: /^index\.html$/, fileStem: 'home', openGraphType: 'website' },
  { matches: /^lookup\/index\.html$/, fileStem: 'lookup', openGraphType: 'website' },
  { matches: /^legislators\/index\.html$/, fileStem: 'legislators', openGraphType: 'website' },
  {
    matches: /^legislators\/[^/]+\/index\.html$/,
    fileStem: 'legislator',
    openGraphType: 'article',
  },
  { matches: /^bills\/.+\/index\.html$/, fileStem: 'bill', openGraphType: 'article' },
  { matches: /^votes\/.+\/index\.html$/, fileStem: 'vote', openGraphType: 'article' },
  { matches: /^methodology\/index\.html$/, fileStem: 'methodology', openGraphType: 'website' },
  { matches: /^methodology\/[^/]+\/index\.html$/, fileStem: 'policy', openGraphType: 'website' },
  { matches: /^404\.html$/, fileStem: 'not-found', openGraphType: 'website' },
];

function expectationOf(relativePath: string): PageTypeExpectation {
  const found = PAGE_TYPE_EXPECTATIONS.filter((type) => type.matches.test(relativePath));
  const [type] = found;
  if (found.length !== 1 || type === undefined) {
    throw new Error(`${relativePath} matches ${found.length} page types`);
  }
  return type;
}

async function build(outDirectory: string, databaseUrl: string, siteOrigin: string): Promise<void> {
  await execFileAsync(process.execPath, [ASTRO_CLI, 'build', '--outDir', outDirectory], {
    cwd: WEB_PACKAGE_ROOT,
    timeout: BUILD_TIMEOUT_MILLIS,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: process.env['HOME'] ?? '',
      ASTRO_TELEMETRY_DISABLED: '1',
      WEB_DATABASE_URL: databaseUrl,
      SITE_ORIGIN: siteOrigin,
    },
  });
}

/** Runs the web-check command as the recipe does; resolves with its exit code and output. */
async function runCheckCommand(
  clientDirectory: string,
  siteOrigin: string,
): Promise<{ readonly exitCode: number; readonly output: string }> {
  const args = [
    '--conditions=development',
    '--import',
    'tsx',
    'packages/web/scripts/check-share-assets.ts',
    clientDirectory,
  ];
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, args, {
      cwd: REPOSITORY_ROOT,
      env: { PATH: process.env['PATH'] ?? '', SITE_ORIGIN: siteOrigin },
    });
    return { exitCode: 0, output: `${stdout}${stderr}` };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    return { exitCode: failed.code ?? -1, output: `${failed.stdout}${failed.stderr}` };
  }
}

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });

describe('M2-29 acceptance over a real build', () => {
  const testDatabase = useFreshTestDatabase();
  let databaseUrl = '';
  let scratch = '';
  let outDirectory = '';
  let client = '';
  let site: BuiltSite;

  beforeAll(async () => {
    databaseUrl = await createTestWebLoginRole(
      testDatabase.pool,
      testDatabase.connectionString,
      ROLE,
    );
    await seedAll(testDatabase.db);
    await insertReadModelScenario(testDatabase.db);
    await mkdir(BUILDS_DIRECTORY, { recursive: true });
    scratch = await mkdtemp(join(BUILDS_DIRECTORY, 'share-qa-'));
    outDirectory = join(scratch, 'build');
    client = join(outDirectory, 'client');
    await build(outDirectory, databaseUrl, `${ORIGIN}/`);
    site = await readBuiltSite(client);
  });

  afterAll(async () => {
    await rm(scratch, { recursive: true, force: true });
    await dropTestWebLoginRole(testDatabase.pool, ROLE);
  });

  const documentOf = (relativePath: string): Document =>
    new JSDOM(readText(site, relativePath) ?? '').window.document;

  it('every built page carries the full tag set of its type, exactly once', () => {
    const pages = listBuiltPagePaths(site);
    const stemsSeen = new Set<string>();
    for (const path of pages) {
      const { fileStem, openGraphType } = expectationOf(path);
      stemsSeen.add(fileStem);
      const document = documentOf(path);
      const only = (selector: string): Element => {
        const found = document.querySelectorAll(selector);
        expect(found.length, `${path} ${selector}`).toBe(1);
        return found[0] as Element;
      };
      const property = (key: string): string =>
        only(`head meta[property="${key}"]`).getAttribute('content') ?? '';
      const description = only('head meta[name="description"]').getAttribute('content');
      expect(property('og:type'), path).toBe(openGraphType);
      expect(property('og:site_name'), path).toBe('just us');
      expect(`${property('og:title')} | just us`, path).toBe(document.title);
      expect(property('og:description'), path).toBe(description);
      expect(property('og:image'), path).toBe(`${ORIGIN}/share/${fileStem}-v1.png`);
      expect(property('og:image:type'), path).toBe('image/png');
      expect(property('og:image:width'), path).toBe('1200');
      expect(property('og:image:height'), path).toBe('630');
      expect(property('og:image:alt').startsWith('just us. '), path).toBe(true);
      expect(only('head meta[name="twitter:card"]').getAttribute('content'), path).toBe(
        'summary_large_image',
      );
      if (path === '404.html') {
        expect(document.querySelectorAll('link[rel="canonical"], meta[property="og:url"]')).toEqual(
          expect.objectContaining({ length: 0 }),
        );
      } else {
        const url = `${ORIGIN}${path === 'index.html' ? '/' : `/${path.replace(/\/index\.html$/, '')}`}`;
        expect(only('head link[rel="canonical"]').getAttribute('href'), path).toBe(url);
        expect(property('og:url'), path).toBe(url);
      }
      if (fileStem === 'vote') {
        expect(description?.length, path).toBeLessThanOrEqual(160);
      }
    }
    expect(stemsSeen.size, 'the build holds all nine page types').toBe(9);
  });

  it('og:url on every page is its canonical and its sitemap entry, one to one', () => {
    const listed = [...site.files.keys()]
      .filter((path) => /^sitemap-[a-z]+\.xml$/.test(path))
      .flatMap((path) =>
        [...(readText(site, path) ?? '').matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]),
      );
    const shared = listBuiltPagePaths(site)
      .filter((path) => path !== '404.html')
      .map((path) =>
        documentOf(path).querySelector('meta[property="og:url"]')?.getAttribute('content'),
      );
    expect(listed.toSorted()).toEqual(shared.toSorted());
    expect(new Set(listed).size).toBe(listed.length);
  });

  it('each card is a 1200×630 greyscale PNG of at most 40 KiB, and there are exactly nine', () => {
    const images = [...site.files.keys()].filter((path) => path.startsWith('share/'));
    expect(images).toHaveLength(9);
    for (const path of images) {
      const bytes = Buffer.from(site.files.get(path) ?? []);
      expect(bytes.subarray(1, 4).toString(), path).toBe('PNG');
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], path).toEqual([1200, 630]);
      // IHDR colour type 0: greyscale, so no card can carry a party colour.
      expect(bytes[25], path).toBe(0);
      expect(bytes.byteLength, path).toBeLessThanOrEqual(40 * 1024);
    }
  });

  it('the icons ship as committed and name no other host', async () => {
    for (const name of [
      'icon.svg',
      'favicon.ico',
      'apple-touch-icon.png',
      'icon-192.png',
      'icon-512.png',
      'icon-maskable-512.png',
      'manifest.webmanifest',
    ]) {
      const committed = await readFile(join(WEB_PACKAGE_ROOT, 'public', name));
      expect(Buffer.from(site.files.get(name) ?? []).equals(committed), name).toBe(true);
    }
    const svg = (readText(site, 'icon.svg') ?? '').replace('http://www.w3.org/2000/svg', '');
    expect(svg).not.toMatch(/https?:|href|url\(|<script|<image/);
    expect(readText(site, 'manifest.webmanifest')).not.toMatch(/https?:|"\/\//);
  });

  it('the results page of the built server has the icons and no share or canonical tags', async () => {
    const port = await freePort();
    const server: ChildProcess = spawn(
      process.execPath,
      [join(WEB_PACKAGE_ROOT, 'scripts/serve-web.ts'), outDirectory],
      {
        env: {
          PATH: process.env['PATH'] ?? '',
          HOST: '127.0.0.1',
          PORT: String(port),
          WEB_DATABASE_URL: databaseUrl,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        const onData = (data: Buffer): void => {
          if (data.toString().includes('Server listening on')) {
            resolve();
          }
        };
        server.stdout?.on('data', onData);
        server.stderr?.on('data', onData);
        server.once('exit', (code) => reject(new Error(`server exited with ${code}`)));
      });
      // An empty address is refused before any geocoder call: nothing leaves this machine.
      const response = await fetch(`http://127.0.0.1:${port}/lookup/results`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'address=',
      });
      const html = await response.text();
      expect(html).toContain('<h1');
      expect(html).not.toMatch(/property="og:|name="twitter:|rel="canonical"/);
      for (const href of ['/favicon.ico', '/icon.svg', '/apple-touch-icon.png']) {
        expect(html).toContain(`href="${href}"`);
      }
      expect(html).toContain('href="/manifest.webmanifest"');
    } finally {
      server.kill('SIGTERM');
    }
  });

  describe('check-share-assets on damaged copies of the build', () => {
    const BILL = 'bills/us/119/hr/5/index.html';
    const BILL_IMAGE = 'share/bill-v1.png';

    const tagPattern = (key: string): RegExp =>
      new RegExp(`<(?:meta|link)[^>]*(?:property|name|rel)="${key}"[^>]*>`);

    function damaged(path: string, content: string | Uint8Array): BuiltSite {
      const files = new Map(site.files);
      files.set(path, typeof content === 'string' ? new TextEncoder().encode(content) : content);
      return { files };
    }

    function damagedTag(key: string, change: (tag: string) => string): BuiltSite {
      const html = readText(site, BILL) ?? '';
      const tag = tagPattern(key).exec(html)?.[0];
      if (tag === undefined) {
        throw new Error(`no ${key} tag to damage`);
      }
      const changed = change(tag);
      expect(changed, key).not.toBe(tag);
      return damaged(BILL, html.replace(tag, changed));
    }

    const checksOf = (copy: BuiltSite): readonly string[] =>
      checkShareAssets(copy, ORIGIN).failures.map((failure) => failure.check);

    const content = (value: string) => (tag: string) =>
      tag.replace(/content="[^"]*"/, `content="${value}"`);

    const { missingTag, duplicateTag, wrongValue, foreignUrl, badImage, missingImage } =
      SHARE_ASSET_CHECKS;

    it('passes the undamaged build', () => {
      expect(checkShareAssets(site, ORIGIN).failures).toEqual([]);
    });

    it.each([
      ['no og:image', 'og:image', () => '', missingTag],
      ['two og:image tags', 'og:image', (tag: string) => tag + tag, duplicateTag],
      ['a relative og:image', 'og:image', content('/share/bill-v1.png'), wrongValue],
      ['a protocol-relative og:image', 'og:image', content('//cdn.example/a.png'), foreignUrl],
      ['og:image:width 800', 'og:image:width', content('800'), wrongValue],
      ['og:image:height 600', 'og:image:height', content('600'), wrongValue],
      ['no alt tag', 'og:image:alt', () => '', missingTag],
      ['an empty alt', 'og:image:alt', content(''), wrongValue],
      ['off-origin og:url', 'og:url', content('https://evil.example/bills'), foreignUrl],
      [
        'og:url on a look-alike host',
        'og:url',
        content(`${ORIGIN}.evil.example/bills/us/119/hr/5`),
        foreignUrl,
      ],
      [
        'og:url over http',
        'og:url',
        content('http://preview.example.org/bills/us/119/hr/5'),
        foreignUrl,
      ],
      ['two canonical links', 'canonical', (tag: string) => tag + tag, duplicateTag],
      ['twitter:card summary', 'twitter:card', content('summary'), wrongValue],
    ] as const)('fails on %s', (_case, key, change, expected) => {
      expect(checksOf(damagedTag(key, change))).toContain(expected);
    });

    it.each([
      ['a JPEG under a .png name', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70])],
      ['an empty file', new Uint8Array()],
    ])('fails on %s', (_case, bytes) => {
      expect(checksOf(damaged(BILL_IMAGE, bytes))).toEqual([badImage]);
    });

    it('fails on a real image padded past 40 KiB, and on one of the wrong dimensions', () => {
      const real = site.files.get(BILL_IMAGE) ?? new Uint8Array();
      const padded = new Uint8Array(40 * 1024 + 1);
      padded.set(real);
      expect(checksOf(damaged(BILL_IMAGE, padded))).toEqual([badImage]);
      const icon = site.files.get('icon-512.png') ?? new Uint8Array();
      expect(checksOf(damaged(BILL_IMAGE, icon))).toEqual([badImage]);
      const files = new Map(site.files);
      files.delete(BILL_IMAGE);
      expect(checksOf({ files })).toEqual([missingImage]);
    });

    it('the command exits 0 on the build and 1 on a damaged copy or the wrong origin', async () => {
      expect(await runCheckCommand(client, ORIGIN)).toMatchObject({ exitCode: 0 });
      expect(await runCheckCommand(client, 'https://other.example.org')).toMatchObject({
        exitCode: 1,
      });
      const copy = join(scratch, 'damaged');
      await cp(client, copy, { recursive: true });
      const html = (await readFile(join(copy, BILL), 'utf8')).replace(tagPattern('og:image'), '');
      await writeFile(join(copy, BILL), html);
      const result = await runCheckCommand(copy, ORIGIN);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain('no <meta property="og:image">');
    });
  });

  describe('builds that SITE_ORIGIN must stop', () => {
    it.each([
      [
        'a 63-character label',
        `https://${'a'.repeat(63)}.example.org`,
        'WEB_SHARE_IMAGE_TEXT_INVALID',
      ],
      ['a port', 'https://preview.example.org:8443', 'WEB_SITE_ORIGIN_INVALID'],
      ['an unencoded IDN host', 'https://bücher.example.org', 'WEB_SITE_ORIGIN_INVALID'],
    ])(
      '%s fails with %s',
      async (_case, origin, code) => {
        const failure = await build(join(scratch, 'refused'), databaseUrl, origin).then(
          () => 'the build succeeded',
          (error: { stdout?: string; stderr?: string }) => `${error.stdout}${error.stderr}`,
        );
        expect(failure).toContain(code);
      },
      BUILD_TIMEOUT_MILLIS,
    );

    it(
      'a second build of the same data on the same origin gives the same image bytes',
      async () => {
        const again = join(scratch, 'again');
        await build(again, databaseUrl, ORIGIN);
        const rebuilt = await readBuiltSite(join(again, 'client'));
        for (const path of site.files.keys()) {
          if (path.startsWith('share/')) {
            expect(
              Buffer.from(rebuilt.files.get(path) ?? []).equals(
                Buffer.from(site.files.get(path) ?? []),
              ),
              path,
            ).toBe(true);
          }
        }
      },
      BUILD_TIMEOUT_MILLIS,
    );
  });
});
