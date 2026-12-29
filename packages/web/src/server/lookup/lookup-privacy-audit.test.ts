/**
 * A static audit of the lookup's "never" rules over packages/web/src (design §8.1, AC 1), so a new
 * reveal, logger call, GET form, query read or cache header has to be a conscious change to this file.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SOURCE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SOURCE_EXTENSIONS = /\.(?:ts|astro|vue)$/;
const TEST_FILE = /\.test\.ts$/;

/** Comments blanked, so prose about `.reveal()` or a logger is not counted. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function listFiles(directory: string): readonly string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'fixtures' ? [] : listFiles(path);
    }
    return SOURCE_EXTENSIONS.test(entry.name) ? [path] : [];
  });
}

/** Production source: everything under src/ except tests, test support and fixtures. */
const PRODUCTION_FILES = listFiles(SOURCE_ROOT)
  .map((path) => ({
    path: relative(SOURCE_ROOT, path).split('\\').join('/'),
    code: withoutComments(readFileSync(path, 'utf8')),
  }))
  .filter(({ path }) => !TEST_FILE.test(path) && !path.startsWith('testing/'));

function filesMatching(pattern: RegExp): Readonly<Record<string, readonly string[]>> {
  return Object.fromEntries(
    PRODUCTION_FILES.flatMap(({ path, code }) => {
      const found = [...code.matchAll(pattern)].map((match) => match[0]);
      return found.length === 0 ? [] : [[path, found.toSorted()] as const];
    }),
  );
}

describe('the lookup privacy rules, by static audit', () => {
  it('finds the files it audits', () => {
    expect(PRODUCTION_FILES.map(({ path }) => path)).toEqual(
      expect.arrayContaining([
        'pages/lookup/results.astro',
        'server/lookup/handle-lookup-request.ts',
      ]),
    );
  });

  it('reveals a Secret only in lookup-resolved.astro (the matched address), the database URLs, the webhook credentials, the form secret and the two mail links', () => {
    expect(filesMatching(/[A-Za-z_][\w.]*\.reveal\(\)/g)).toEqual({
      'components/lookup/lookup-resolved.astro': ['view.matchedAddress.reveal()'],
      'server/build-database.ts': ['environment.WEB_DATABASE_URL.reveal()'],
      'server/postmark-webhook/webhook-credentials.ts': [
        'expected.POSTMARK_WEBHOOK_PASSWORD.reveal()',
        'expected.POSTMARK_WEBHOOK_USERNAME.reveal()',
      ],
      'server/server-database.ts': ['environment.WEB_DATABASE_URL.reveal()'],
      'server/subscribe/district-selection.ts': ['secret.reveal()'],
      'server/subscribe/subscribe-paths.ts': ['token.reveal()', 'token.reveal()'],
      'server/subscriber-database.ts': ['connectionUrl.reveal()'],
    });
  });

  it('calls a logger only in the three log files', () => {
    expect(
      Object.keys(filesMatching(/\b(?:logger|log)\.(?:trace|debug|info|warn|error|fatal)\(/g)),
    ).toEqual([
      'server/lookup/lookup-log.ts',
      'server/postmark-webhook/webhook-log.ts',
      'server/subscribe/subscribe-log.ts',
    ]);
  });

  it('has no form that submits with GET', () => {
    for (const { path, code } of PRODUCTION_FILES) {
      expect(code, path).not.toMatch(/method\s*=\s*["']?get\b/i);
    }
  });

  it('reads no query string: only read-form-request.ts tests it for emptiness', () => {
    expect(filesMatching(/\.search\b|searchParams/g)).toEqual({
      'server/forms/read-form-request.ts': ['.search'],
    });
    const handler = PRODUCTION_FILES.find(
      ({ path }) => path === 'server/forms/read-form-request.ts',
    );
    expect(handler?.code).toMatch(/new URL\(request\.url\)\.search !== ''/);
  });

  it('sets no Cache-Control other than no-store', () => {
    for (const { path, code } of PRODUCTION_FILES) {
      for (const match of code.matchAll(/cache-control['"]?\]?\s*[:=,]\s*['"]([^'"]+)['"]/gi)) {
        expect(match[1], path).toBe('no-store');
      }
    }
    const response = PRODUCTION_FILES.find(
      ({ path }) => path === 'server/lookup/lookup-response.ts',
    );
    expect(response?.code).toContain("'no-store'");
  });

  it('keeps the route server modules behind results.astro; templates import only the pure copy, paths and views', () => {
    const SERVER_ONLY =
      /from\s+['"]@\/server\/lookup\/(?!lookup-copy['"]|lookup-paths['"]|lookup-view-model['"])([\w-]+)['"]/g;
    const importers = PRODUCTION_FILES.flatMap(({ path, code }) =>
      [...code.matchAll(SERVER_ONLY)]
        .filter(
          (match) =>
            !/import\s+type\b[^;]*$/.test(
              code.slice(Math.max(0, (match.index ?? 0) - 200), match.index),
            ),
        )
        .map((match) => `${path} → ${match[1]}`),
    );
    // The subscribe route reads the visitor's address the same way, for its own rate limiter only.
    expect(importers.filter((entry) => !entry.startsWith('pages/lookup/results.astro'))).toEqual([
      'pages/subscribe.astro → client-network',
    ]);
    expect(importers).toEqual(
      expect.arrayContaining([
        'pages/lookup/results.astro → handle-lookup-request',
        'pages/lookup/results.astro → lookup-services',
      ]),
    );
  });

  it('keeps the subscribe server modules behind their routes; templates import only the pure ones', () => {
    const SERVER_ONLY =
      /from\s+['"]@\/server\/subscribe\/(?!subscribe-(?:copy|paths|response|form-schema)['"])([\w-]+)['"]/g;
    const importers = new Set(
      PRODUCTION_FILES.filter(({ path }) => !path.startsWith('server/')).flatMap(({ path, code }) =>
        [...code.matchAll(SERVER_ONLY)].map(() => path),
      ),
    );
    expect([...importers].toSorted()).toEqual([
      'pages/lookup/results.astro',
      'pages/subscribe.astro',
      'pages/subscribe/confirm/[token].astro',
      'pages/unsubscribe/[token].astro',
    ]);
  });

  it('keeps the island free of workspace packages and server code', () => {
    const island = PRODUCTION_FILES.find(
      ({ path }) => path === 'components/lookup/lookup-form.vue',
    );
    const specifiers = [...(island?.code ?? '').matchAll(/from\s+['"]([^'"]+)['"]/g)].map(
      (match) => match[1],
    );
    expect(specifiers.toSorted()).toEqual([
      './lookup-form-validation',
      '@/components/ui/button',
      '@/components/ui/input',
      '@/components/ui/label',
      'vue',
    ]);
    const validation = PRODUCTION_FILES.find(
      ({ path }) => path === 'components/lookup/lookup-form-validation.ts',
    );
    expect(validation?.code).not.toMatch(/\bfrom\s+['"]/);
  });

  it('imports @just-us/geo/testing only from test support', () => {
    expect(Object.keys(filesMatching(/@just-us\/geo\/testing/g))).toEqual([]);
  });
});
