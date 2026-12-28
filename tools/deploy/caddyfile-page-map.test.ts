/**
 * The Caddyfile's page map against the fold and the built site (M2-25 §8.3). A page type known to Caddy
 * only would make the fold refuse the log; a page known to neither would be counted as `other`.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { METHOD_CLASSES, PAGE_TYPES } from '../../packages/ingest/src/page-views/page-view-key.js';
import { REPOSITORY_ROOT, readRepositoryFile } from './deploy-files.js';

const caddyfile = readRepositoryFile('deploy/caddy/Caddyfile');
const CLIENT_DIRECTORY = join(REPOSITORY_ROOT, 'packages/web/dist/client');

interface MapRow {
  readonly input: string;
  readonly outputs: readonly string[];
}

/** The rows of `map <source> …`: whitespace-separated tokens, optionally quoted. */
function mapRows(source: string): readonly MapRow[] {
  const start = caddyfile.indexOf(`\tmap ${source} `);
  expect(start, source).toBeGreaterThan(-1);
  const body = caddyfile.slice(
    caddyfile.indexOf('\n', start) + 1,
    caddyfile.indexOf('\n\t}', start),
  );
  return body.split('\n').map((row) => {
    const tokens = [...row.matchAll(/"([^"]*)"|(\S+)/g)].map((match) => match[1] ?? match[2] ?? '');
    return { input: tokens[0] ?? '', outputs: tokens.slice(1) };
  });
}

const pageRows = mapRows('{http.request.orig_uri.path}');

/** What Caddy's `map` does: rows in order, `~` starts a regular expression, then `default`. */
function classify(path: string): { readonly type: string; readonly path: string } {
  for (const { input, outputs } of pageRows) {
    const match = input.startsWith('~') ? new RegExp(input.slice(1)).exec(path) : null;
    if (match !== null || input === path || input === 'default') {
      const pagePath = (outputs[1] ?? '').replace(/\$\{(\d)\}/g, (_all, group: string) => {
        return match?.[Number(group)] ?? '';
      });
      return { type: outputs[0] ?? '', path: pagePath };
    }
  }
  throw new Error('the page map has no default row');
}

function builtPagePaths(directory: string, prefix = ''): readonly string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return builtPagePaths(join(directory, entry.name), `${prefix}/${entry.name}`);
    }
    return entry.name === 'index.html' ? [prefix === '' ? '/' : prefix] : [];
  });
}

describe('the Caddyfile page map (M2-25)', () => {
  it('writes exactly the page types and method classes the fold accepts', () => {
    // A type may have several rows (`asset` has two since M2-29).
    expect([...new Set(pageRows.map((row) => row.outputs[0]))].toSorted()).toEqual(
      [...PAGE_TYPES].sort(),
    );
    expect(
      mapRows('{method}')
        .map((row) => row.outputs[0])
        .toSorted(),
    ).toEqual([...METHOD_CLASSES].sort());
  });

  it.each([
    ['/', 'home', '/'],
    ['/legislators', 'legislators_index', '/legislators'],
    ['/legislators/', 'legislators_index', '/legislators'],
    ['/legislators/andre-carson/', 'legislator', '/legislators/andre-carson'],
    ['/bills/in/2018ss1/hb/1001', 'bill', '/bills/in/2018ss1/hb/1001'],
    ['/votes/us/119/2/senate/244', 'vote', '/votes/us/119/2/senate/244'],
    ['/votes/in/2026/house/h-0123456789abcdef', 'vote', '/votes/in/2026/house/h-0123456789abcdef'],
    ['/lookup/results', 'lookup_results', ''],
    ['/lookup/results/extra', 'other', ''],
    ['/lookup/results?address=x', 'other', ''],
    ['/subscribe', 'subscribe', ''],
    ['/subscribe/', 'other', ''],
    ['/subscribe/confirm/AbC-_0123', 'subscribe_confirm', ''],
    ['/unsubscribe/AbC-_0123', 'unsubscribe', ''],
    ['/unsubscribe', 'other', ''],
    ['/methodology/trademark-policy', 'policy', '/methodology/trademark-policy'],
    ['/_astro/app.abc123.js', 'asset', ''],
    ['/share/bill-v1.png', 'asset', ''],
    ['/share/not-found-v12.png', 'asset', ''],
    ['/favicon.ico', 'asset', ''],
    ['/icon.svg', 'asset', ''],
    ['/apple-touch-icon.png', 'asset', ''],
    ['/icon-192.png', 'asset', ''],
    ['/icon-512.png', 'asset', ''],
    ['/icon-maskable-512.png', 'asset', ''],
    ['/manifest.webmanifest', 'asset', ''],
    ['/share/', 'other', ''],
    ['/share/1 Main St.png', 'other', ''],
    ['/share/bill-v1.png/', 'other', ''],
    ['/faviconXico', 'other', ''],
    ['/sitemap-bills.xml', 'sitemap', ''],
    ['/robots.txt', 'robots', ''],
    ['/legislators/Andre Carson', 'other', ''],
    ['//', 'other', ''],
    // The webhook has no type of its own: it is counted as `other`, without its path (M4-02).
    ['/hooks/postmark', 'other', ''],
  ])('%s is %s', (path, type, pagePath) => {
    expect(classify(path)).toEqual({ type, path: pagePath });
  });

  it('every committed public file is an asset (M2-29)', () => {
    const publicFiles = readdirSync(join(REPOSITORY_ROOT, 'packages/web/public'));
    expect(publicFiles.length).toBeGreaterThan(0);
    expect(publicFiles.filter((name) => classify(`/${name}`).type !== 'asset')).toEqual([]);
  });

  it.skipIf(!existsSync(join(CLIENT_DIRECTORY, 'share')))(
    'every built card image is an asset (needs `just web-build`; M2-29)',
    () => {
      const images = readdirSync(join(CLIENT_DIRECTORY, 'share'));
      expect(images.length).toBeGreaterThan(0);
      expect(images.filter((name) => classify(`/share/${name}`).type !== 'asset')).toEqual([]);
    },
  );

  it.skipIf(!existsSync(join(CLIENT_DIRECTORY, 'index.html')))(
    'every built page has a type of its own and maps to its own path (needs `just web-build`)',
    () => {
      const wrong = builtPagePaths(CLIENT_DIRECTORY).filter((path) => {
        const classified = classify(path);
        return classified.type === 'other' || classified.path !== path;
      });
      expect(wrong).toEqual([]);
    },
  );
});
