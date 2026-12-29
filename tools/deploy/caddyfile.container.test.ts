/**
 * The committed Caddyfile run for real (M2-10 tester): caddy:2.11.9-alpine in front of a static
 * release directory and a stub upstream that records what reaches it. Skipped when Docker or the
 * pinned Caddy image is not available locally. Throwaway containers and one throwaway network,
 * all removed afterwards; nothing published on the host.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT } from './deploy-files.js';

const CADDY_IMAGE = 'caddy:2.11.9-alpine';
const NODE_IMAGE = 'node:24.24.0-bookworm-slim';
const SUFFIX = `${process.pid}-${Date.now()}`;
const NETWORK = `just-us-caddy-test-${SUFFIX}`;
const UPSTREAM = `just-us-caddy-upstream-${SUFFIX}`;
const CADDY = `just-us-caddy-under-test-${SUFFIX}`;
const HOST_NAME = CADDY;
/** A network alias of the Caddy container, so the www redirect can be exercised end to end. */
const WWW_HOST_NAME = `www.${CADDY}`;
const CALL_TIMEOUT_MS = 90_000;

const hasImage = (image: string): boolean =>
  spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0;
const available = hasImage(CADDY_IMAGE) && hasImage(NODE_IMAGE);

function docker(args: readonly string[], input?: string) {
  return spawnSync('docker', [...args], {
    encoding: 'utf8',
    timeout: CALL_TIMEOUT_MS,
    ...(input === undefined ? {} : { input }),
  });
}

/** The shape of the CSP header Astro sends with an on-demand page (M2-30). */
const UPSTREAM_CSP = "script-src 'self' 'sha256-c3R1Yg=='; style-src 'self';";

const UPSTREAM_SCRIPT = `
const http = require('http');
let hits = [];
http.createServer((req, res) => {
  if (req.url === '/__hits') { res.end(JSON.stringify(hits)); return; }
  hits.push({ method: req.method, url: req.url, xff: req.headers['x-forwarded-for'] ?? null, proto: req.headers['x-forwarded-proto'] ?? null, origin: req.headers['origin'] ?? null, secFetchSite: req.headers['sec-fetch-site'] ?? null, contentType: req.headers['content-type'] ?? null, contentLength: req.headers['content-length'] ?? null });
  res.writeHead(200, { 'content-type': 'text/plain', 'content-security-policy': ${JSON.stringify(UPSTREAM_CSP)} });
  res.end('from-upstream');
}).listen(4321, '0.0.0.0');
`;

/** Runs in the node container on the test network; prints one JSON array of results. */
const CLIENT_SCRIPT = `
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const base = 'https://${HOST_NAME}';
const specs = JSON.parse(process.argv[1]);
(async () => {
  const out = [];
  for (const spec of specs) {
    const res = await fetch((spec.url ?? base) + spec.path, { method: spec.method ?? 'GET', headers: spec.headers ?? {}, body: spec.body, redirect: 'manual' });
    out.push({ status: res.status, headers: Object.fromEntries(res.headers), body: (await res.text()).slice(0, 400) });
  }
  const hits = process.argv[2] === 'nohits' ? [] : await (await fetch('http://${UPSTREAM}:4321/__hits')).json();
  console.log(JSON.stringify({ out, hits }));
})().catch((e) => { console.log(JSON.stringify({ error: String(e) })); process.exit(1); });
`;

/** fetch refuses TRACE/TRACK, so these go through node:https. Prints one JSON object: answers and upstream hits. */
const RAW_METHOD_SCRIPT = `
const https = require('https');
const specs = JSON.parse(process.argv[1]);
(async () => {
  const answers = [];
  for (const spec of specs) {
    answers.push(await new Promise((resolve) => {
      const req = https.request({ host: '${HOST_NAME}', port: 443, path: spec.path, method: spec.method, rejectUnauthorized: false }, (res) => { let body = ''; res.on('data', (part) => { body += part; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body })); });
      req.on('error', (e) => resolve({ status: 0, headers: {}, body: String(e) }));
      req.end();
    }));
  }
  const hits = await (await fetch('http://${UPSTREAM}:4321/__hits')).json();
  console.log(JSON.stringify({ answers, hits }));
})();
`;

function askRawMethods(probes: readonly { path: string; method: string }[]): {
  readonly answers: readonly Answer[];
  readonly hits: readonly unknown[];
} {
  const result = docker([
    'run',
    '--rm',
    '--network',
    NETWORK,
    NODE_IMAGE,
    'node',
    '-e',
    RAW_METHOD_SCRIPT,
    JSON.stringify(probes),
  ]);
  return JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}') as {
    answers: Answer[];
    hits: unknown[];
  };
}

interface Probe {
  /** Origin to ask instead of https://HOST_NAME. */
  readonly url?: string;
  readonly path: string;
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}
interface Answer {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}
interface Outcome {
  readonly out: readonly Answer[];
  readonly hits: readonly {
    method: string;
    url: string;
    xff: string | null;
    proto: string | null;
    origin: string | null;
    secFetchSite: string | null;
    contentType: string | null;
    contentLength: string | null;
  }[];
}

function ask(probes: readonly Probe[], skipHits = false): Outcome {
  const result = docker([
    'run',
    '--rm',
    '--network',
    NETWORK,
    NODE_IMAGE,
    'node',
    '-e',
    CLIENT_SCRIPT,
    JSON.stringify(probes),
    ...(skipHits ? ['nohits'] : []),
  ]);
  return JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}') as Outcome;
}

/** The Caddyfile's security_headers snippet plus the staging noindex, as a visitor receives them. */
const EXPECTED_SECURITY_HEADERS = {
  'strict-transport-security': 'max-age=86400',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
  'content-security-policy':
    "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
  'permissions-policy':
    'geolocation=(), camera=(), microphone=(), payment=(), usb=(), browsing-topics=()',
  'cross-origin-opener-policy': 'same-origin',
  'x-robots-tag': 'noindex, nofollow',
} as const;

function expectSecurityHeaders(
  label: string | number,
  headers: Readonly<Record<string, string>>,
  upstreamPolicies: readonly string[] = [],
): void {
  // Repeated headers arrive joined with ', ', so an exact match also proves how many were sent.
  expect(headers, String(label)).toMatchObject({
    ...EXPECTED_SECURITY_HEADERS,
    'content-security-policy': [
      ...upstreamPolicies,
      EXPECTED_SECURITY_HEADERS['content-security-policy'],
    ].join(', '),
  });
  expect(headers['server'], String(label)).toBeUndefined();
}

describe.skipIf(!hasImage(CADDY_IMAGE))(
  'Caddyfile validates with the shipped host.env defaults',
  () => {
    const validate = (environment: readonly string[]) =>
      docker([
        'run',
        '--rm',
        '-v',
        `${join(REPOSITORY_ROOT, 'deploy/caddy/Caddyfile')}:/etc/caddy/Caddyfile:ro`,
        ...environment.flatMap((entry) => ['-e', entry]),
        CADDY_IMAGE,
        'caddy',
        'validate',
        '--config',
        '/etc/caddy/Caddyfile',
        '--adapter',
        'caddyfile',
      ]);
    const base = [
      'SITE_ADDRESS=staging.example.org',
      'CADDY_TLS=internal',
      'JUST_US_ENVIRONMENT=staging',
    ];

    it('with an ACME e-mail set (control)', () => {
      const result = validate([...base, 'ACME_EMAIL=ops@example.invalid']);
      expect(`${result.stdout}${result.stderr}`).toContain('Valid configuration');
    });

    it('with ACME_EMAIL empty, as deploy/inputs.env ships it (input 4 unanswered)', () => {
      // DEFECT (blocker): `email {$ACME_EMAIL:}` leaves `email` with no argument, so Caddy refuses the
      // file; install.sh's `caddy validate` then aborts the first install and Caddy never starts.
      const result = validate([...base, 'ACME_EMAIL=']);
      expect(`${result.stdout}${result.stderr}`).toContain('Valid configuration');
    });

    it('with ACME_EMAIL unset', () => {
      const result = validate(base);
      expect(`${result.stdout}${result.stderr}`).toContain('Valid configuration');
    });

    it.each([
      ['set (a registered domain)', ['WWW_SITE_ADDRESS=www.staging.example.org']],
      ['empty (an EC2 hostname)', ['WWW_SITE_ADDRESS=']],
      [
        'set with an ACME e-mail as CADDY_TLS',
        ['WWW_SITE_ADDRESS=www.staging.example.org', 'CADDY_TLS=ops@example.invalid'],
      ],
    ])('with WWW_SITE_ADDRESS %s (M2-22)', (_label, extra) => {
      const result = validate([...base, ...extra]);
      expect(`${result.stdout}${result.stderr}`).toContain('Valid configuration');
    });

    it('as compose.local.yml runs it: SITE_ADDRESS=localhost, no WWW_SITE_ADDRESS', () => {
      const result = validate(['SITE_ADDRESS=localhost', 'CADDY_TLS=internal']);
      expect(`${result.stdout}${result.stderr}`).toContain('Valid configuration');
    });
  },
);

describe.skipIf(!available)('Caddyfile behaviour', { timeout: CALL_TIMEOUT_MS * 2 }, () => {
  let siteRoot = '';

  beforeAll(() => {
    const scratchRoot = join(REPOSITORY_ROOT, '.deploy-local');
    mkdirSync(scratchRoot, { recursive: true });
    siteRoot = mkdtempSync(join(scratchRoot, 'caddy-test-'));
    const client = join(siteRoot, 'releases', 'r1', 'client');
    const write = (path: string, text: string): void => {
      mkdirSync(join(client, path, '..'), { recursive: true });
      writeFileSync(join(client, path), text);
    };
    write('index.html', 'HOME');
    write('404.html', 'NOT-FOUND-PAGE');
    write('lookup/index.html', 'LOOKUP-FORM');
    write('bills/us/119/hr/1/index.html', 'BILL-PAGE');
    write('_astro/app.abc123.js', 'console.x');
    write('manifest.webmanifest', '{}');
    write('share/bill-v1.png', 'PNG');
    write('favicon.ico', 'ICO');
    mkdirSync(join(siteRoot, 'releases', 'r1', 'server'), { recursive: true });
    spawnSync('ln', ['-sfn', 'releases/r1', join(siteRoot, 'current')]);

    docker(['network', 'create', NETWORK]);
    docker([
      'run',
      '-d',
      '--name',
      UPSTREAM,
      '--network',
      NETWORK,
      NODE_IMAGE,
      'node',
      '-e',
      UPSTREAM_SCRIPT,
    ]);
    const started = docker([
      'run',
      '-d',
      '--name',
      CADDY,
      '--network',
      NETWORK,
      '--network-alias',
      WWW_HOST_NAME,
      '-v',
      `${join(REPOSITORY_ROOT, 'deploy/caddy/Caddyfile')}:/etc/caddy/Caddyfile:ro`,
      '-v',
      `${siteRoot}:/site:ro`,
      '-e',
      `SITE_ADDRESS=${HOST_NAME}`,
      '-e',
      `WWW_SITE_ADDRESS=${WWW_HOST_NAME}`,
      '-e',
      'CADDY_TLS=internal',
      '-e',
      'JUST_US_ENVIRONMENT=staging',
      '-e',
      `WEB_UPSTREAM=${UPSTREAM}:4321`,
      '-e',
      'SITE_DIR=/site',
      CADDY_IMAGE,
    ]);
    expect(started.status, started.stderr).toBe(0);
    // Wait for the listener (internal CA issuance takes a moment).
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const probe = ask([{ path: '/' }]);
      if (probe.out?.[0]?.status === 200) {
        return;
      }
      spawnSync('sleep', ['1']);
    }
    throw new Error(`caddy never answered: ${docker(['logs', CADDY]).stderr}`);
  });

  afterAll(() => {
    docker(['rm', '-f', CADDY, UPSTREAM]);
    docker(['network', 'rm', NETWORK]);
    if (siteRoot !== '') {
      rmSync(siteRoot, { recursive: true, force: true });
    }
  });

  it('serves pages: directory-format paths without a redirect, one canonical URL per page', () => {
    const { out, hits } = ask([
      { path: '/' },
      { path: '/bills/us/119/hr/1' },
      { path: '/bills/us/119/hr/1/' },
      { path: '/lookup' },
      { path: '/nope/missing' },
    ]);
    expect(out[0]).toMatchObject({ status: 200, body: 'HOME' });
    expect(out[1]).toMatchObject({ status: 200, body: 'BILL-PAGE' });
    expect(out[2]?.status).toBe(308);
    expect(out[2]?.headers['location']).toBe(`https://${HOST_NAME}/bills/us/119/hr/1`);
    expect(out[3]).toMatchObject({ status: 200, body: 'LOOKUP-FORM' });
    expect(out[4]).toMatchObject({ status: 404 });
    expect(out[4]?.body).toBe('NOT-FOUND-PAGE');
    expect(hits).toEqual([]);
  });

  it('redirects www to the apex with 308, path kept and query dropped, before anything reaches Node (M2-22)', () => {
    const www = `https://${WWW_HOST_NAME}`;
    const { out, hits } = ask([
      { url: www, path: '/bills/us/119/hr/1?utm=1' },
      { url: www, path: '/' },
      { url: www, path: '/lookup/results', method: 'POST', body: 'a=b' },
    ]);
    expect(out[0]?.status).toBe(308);
    expect(out[0]?.headers['location']).toBe(`https://${HOST_NAME}/bills/us/119/hr/1`);
    expect(out[1]?.headers['location']).toBe(`https://${HOST_NAME}/`);
    expect(out[2]?.status).toBe(308);
    expect(out[2]?.headers['location']).toBe(`https://${HOST_NAME}/lookup/results`);
    expect(hits).toEqual([]);
  });

  it('a decoded ?, # or space never reaches a Location: www and trailing-slash redirects go to the bare root (M2-22 review)', () => {
    const www = `https://${WWW_HOST_NAME}`;
    const oddPaths = ['/foo%3Faddress=1%20Main%20St', '/foo%23address', '/foo%20Main%20St'];
    const { out, hits } = ask([
      ...oddPaths.map((path) => ({ url: www, path })),
      ...oddPaths.map((path) => ({ path: `${path}/` })),
      { url: www, path: '/foo%3Fa=1/' },
    ]);
    expect(out).toHaveLength(oddPaths.length * 2 + 1);
    for (const answer of out) {
      expect(answer.status).toBe(308);
      const location = answer.headers['location'] ?? '';
      expect(location).toBe(`https://${HOST_NAME}/`);
      expect(location).not.toMatch(/[?#\s]/);
    }
    expect(hits).toEqual([]);
  });

  it('a trailing-slash redirect drops the query string (intentional: M2-09 privacy)', () => {
    // Ruled intentional in the fix pass: a query is never carried forward to a canonical page URL.
    const { out } = ask([{ path: '/bills/us/119/hr/1/?utm=1' }]);
    expect(out[0]?.status).toBe(308);
    expect(out[0]?.headers['location']).toBe(`https://${HOST_NAME}/bills/us/119/hr/1`);
  });

  it('never redirects off the site: backslash and double-slash paths (M2-10 review open redirect)', () => {
    const { out } = ask([
      { path: '/%5Cevil.com/' },
      { path: '/%5C%5Cevil.com/' },
      { path: '//evil.com/' },
      { path: '/bills/%5Cevil.com/' },
    ]);
    for (const answer of out) {
      const location = answer.headers['location'];
      if (location !== undefined) {
        expect(location.startsWith(`https://${HOST_NAME}/`), location).toBe(true);
        expect(location).not.toContain('\\');
      }
    }
    expect(out[0]?.status).not.toBe(308);
    expect(out[1]?.status).not.toBe(308);
    expect(out[3]?.status).not.toBe(308);
  });

  it('answers TRACE and TRACK with 405 before any redirect or proxy', () => {
    const before = askRawMethods([]).hits.length;
    const { answers, hits } = askRawMethods([
      { path: '/lookup/results', method: 'TRACE' },
      { path: '/lookup/results?x=PROBE', method: 'TRACE' },
      { path: '/bills/us/119/hr/1/', method: 'TRACE' },
      { path: '/lookup/results', method: 'TRACK' },
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([405, 405, 405, 405]);
    expect(hits.length).toBe(before);
  });

  it('caches hashed assets forever and pages not at all; sets the staging and security headers', () => {
    const { out } = ask([{ path: '/_astro/app.abc123.js' }, { path: '/' }]);
    expect(out[0]?.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(out[1]?.headers['cache-control']).toBe('no-cache');
    for (const answer of out) {
      expect(answer.headers['x-robots-tag']).toBe('noindex, nofollow');
      expect(answer.headers['x-content-type-options']).toBe('nosniff');
      expect(answer.headers['strict-transport-security']).toMatch(/^max-age=\d+$/);
      expect(answer.headers['server']).toBeUndefined();
    }
  });

  it("types the web manifest without the host's /etc/mime.types, and lets icons be revalidated (M2-29)", () => {
    const removed = docker(['exec', CADDY, 'rm', '-f', '/etc/mime.types']);
    expect(removed.status, removed.stderr).toBe(0);
    // Go reads the file once, on the first lookup by extension, so a fresh process must not find it.
    expect(docker(['restart', CADDY]).status).toBe(0);
    let answers: readonly Answer[] = [];
    for (let attempt = 0; attempt < 40 && answers[0]?.status !== 200; attempt += 1) {
      spawnSync('sleep', ['1']);
      answers =
        ask([
          { path: '/manifest.webmanifest' },
          { path: '/share/bill-v1.png' },
          { path: '/favicon.ico' },
        ]).out ?? [];
    }
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
    expect(answers[0]?.headers['content-type']).toBe('application/manifest+json');
    expect(answers[1]?.headers['content-type']).toBe('image/png');
    expect(answers[2]?.headers['content-type']).toMatch(/^image\//);
    for (const answer of answers) {
      expect(answer.headers['cache-control']).toBe('no-cache');
    }
  });

  it('only POST /lookup/results reaches the upstream, and a spoofed X-Forwarded-For is replaced by the peer', () => {
    const { out, hits } = ask([
      {
        path: '/lookup/results',
        method: 'POST',
        body: 'a=b',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-forwarded-for': '6.6.6.6',
        },
      },
      { path: '/lookup/results?address=1+Main+St' },
      { path: '/api/anything' },
      { path: '/lookup/results/extra' },
    ]);
    expect(out[0]).toMatchObject({ status: 200, body: 'from-upstream' });
    expect(out[1]?.status).toBe(303);
    expect(out[1]?.headers['location']).toBe('/lookup');
    expect(out[2]?.status).toBe(404);
    expect(out[3]?.status).toBe(404);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ method: 'POST', url: '/lookup/results', proto: 'https' });
    expect(hits[0]?.xff).not.toBeNull();
    expect(hits[0]?.xff).not.toContain('6.6.6.6');
  });

  it('the digest sign-up, confirm and unsubscribe paths reach the upstream; their neighbours do not (M4-01)', () => {
    const before = ask([]).hits.length;
    const token = 't'.repeat(43);
    const proxied = [
      { path: '/subscribe', method: 'POST', body: 'a=b' },
      { path: '/subscribe' },
      { path: `/subscribe/confirm/${token}` },
      { path: `/subscribe/confirm/${token}`, method: 'POST', body: '' },
      { path: `/unsubscribe/${token}` },
      { path: `/unsubscribe/${token}`, method: 'POST', body: 'List-Unsubscribe=One-Click' },
    ];
    const { out, hits } = ask([
      ...proxied,
      { path: '/subscribe/other' },
      { path: '/subscribe/confirm' },
      { path: '/unsubscribe' },
      { path: '/subscribers' },
    ]);
    expect(out.map(({ status }) => status)).toEqual([
      200, 200, 200, 200, 200, 200, 404, 404, 404, 404,
    ]);
    expect(hits.slice(before).map(({ method, url }) => [method, url])).toEqual(
      proxied.map(({ path, method }) => [method ?? 'GET', path]),
    );
  });

  it('passes an RFC 8058 one-click POST through as sent: body, type, no Origin added (M4-01)', () => {
    const before = ask([]).hits.length;
    const path = `/unsubscribe/${'t'.repeat(43)}`;
    const body = 'List-Unsubscribe=One-Click';
    const type = 'application/x-www-form-urlencoded';
    const { out, hits } = ask([{ path, method: 'POST', body, headers: { 'content-type': type } }]);
    expect(out[0]?.status).toBe(200);
    expect(out[0]?.headers['location']).toBeUndefined();
    expect(hits.slice(before)).toMatchObject([
      {
        method: 'POST',
        url: path,
        origin: null,
        secFetchSite: null,
        contentType: type,
        contentLength: String(body.length),
      },
    ]);
  });

  it('sends the full security header set, and no Server, on every kind of response (M2-30)', () => {
    const { out } = ask([
      { path: '/' },
      { path: '/_astro/app.abc123.js' },
      { path: '/nope/missing' },
      { path: '/lookup/' },
      { path: '/lookup/results?x=1' },
      { path: '/lookup/results', method: 'POST', body: 'a=b' },
    ]);
    expect(out.map((answer) => answer.status)).toEqual([200, 200, 404, 308, 303, 200]);
    for (const answer of out) {
      const proxied = answer.body === 'from-upstream';
      expectSecurityHeaders(answer.status, answer.headers, proxied ? [UPSTREAM_CSP] : []);
    }
  });

  it("keeps the upstream's own CSP beside the site's on a proxied page; a static page gets exactly one (M2-30)", () => {
    const { out } = ask([{ path: '/lookup/results', method: 'POST', body: 'a=b' }, { path: '/' }]);
    const policies = out.map((answer) => answer.headers['content-security-policy']?.split(', '));
    const sitePolicy = EXPECTED_SECURITY_HEADERS['content-security-policy'];
    expect(policies).toEqual([[UPSTREAM_CSP, sitePolicy], [sitePolicy]]);
  });

  it('sends the same headers with the 405 for TRACE and TRACK, whose body stays empty (M2-30)', () => {
    const { answers } = askRawMethods([
      { path: '/', method: 'TRACE' },
      { path: '/lookup/results', method: 'TRACK' },
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([405, 405]);
    for (const answer of answers) {
      expect(answer.body).toBe('');
      expectSecurityHeaders(answer.status, answer.headers);
    }
  });

  it("passes the browser's Origin to Node unchanged, so only the page's policy can keep it from being null (M2-30)", () => {
    // Caddy cannot tell a same-site `Origin: null` from a forged one, so it must not repair it: the
    // fix is the Referrer-Policy the form page is served with, which decides what the browser sends.
    const seen = ask([]).hits.length;
    const origins = ['null', `https://${HOST_NAME}`];
    const { hits } = ask(
      origins.map((origin) => ({
        path: '/lookup/results',
        method: 'POST',
        body: 'a=b',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      })),
    );
    expect(hits.slice(seen)).toEqual(
      origins.map((origin) => expect.objectContaining({ origin, secFetchSite: null })),
    );
  });

  it('writes no access log and no visitor address or path to its own log', () => {
    ask([{ path: '/secret-marker-path-4821' }, { path: '/bills/us/119/hr/1?marker=9931' }]);
    const logs = docker(['logs', CADDY]);
    const text = `${logs.stdout}${logs.stderr}`;
    expect(text).not.toContain('secret-marker-path-4821');
    expect(text).not.toContain('marker=9931');
    expect(text).not.toMatch(/"remote_ip"|"client_ip"|"uri"/);
  });

  it('serves the friendly 503 with Retry-After when the upstream is down, and static pages keep working', () => {
    docker(['stop', UPSTREAM]);
    const { out } = ask(
      [{ path: '/lookup/results', method: 'POST', body: 'a=b' }, { path: '/' }],
      true,
    );
    expect(out[0]?.status).toBe(503);
    expect(out[0]?.headers['retry-after']).toBe('60');
    expectSecurityHeaders('503', out[0]?.headers ?? {});
    expect(out[0]?.body).toContain('This page is restarting');
    expect(out[1]).toMatchObject({ status: 200, body: 'HOME' });
  });
});
