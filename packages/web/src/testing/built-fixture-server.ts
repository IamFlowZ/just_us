/**
 * The site as deployed, for tests that need a running server: `astro build` with the fixture services
 * (recorded Census answers, a mail outbox instead of Postmark), then `scripts/serve-web.ts` as a child
 * process whose every line is kept. Shared by the lookup and the sign-up route suites.
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { LookupFixtureScenario } from './fixture-lookup-services.js';

const execFileAsync = promisify(execFile);
/** The server entry: Node builtins only, run without tsx (the adapter is in middleware mode). */
const SERVE_WEB = fileURLToPath(new URL('../../scripts/serve-web.ts', import.meta.url));
export const WEB_PACKAGE_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ASTRO_CLI = join(
  dirname(fileURLToPath(import.meta.resolve('astro/package.json'))),
  'bin',
  'astro.mjs',
);
/** Inside the package (git-ignored), so the server chunks resolve third-party packages (M2-04). */
const INTEGRATION_BUILDS_DIRECTORY = join(WEB_PACKAGE_ROOT, '.integration-builds');
export const BUILD_TIMEOUT_MILLIS = 180_000;
const SERVER_START_TIMEOUT_MILLIS = 20_000;
const LOOPBACK = '127.0.0.1';
/** Built in as SITE_ORIGIN, so `security.allowedDomains` names it as on the deployed site (M2-30). */
export const SITE_HOSTNAME = 'lookup.example.org';
export const PUBLIC_ORIGIN = `https://${SITE_HOSTNAME}`;
/** A documentation address (RFC 5737), as Caddy would report the visitor. */
export const VISITOR_ADDRESS = '203.0.113.30';
const LISTENING_LINE = /Server listening on/;

/** Builds the site with the fixture services into its own directory, which the caller removes. */
export async function buildFixtureSite(
  webDatabaseUrl: string,
  { isDigestSignupOpen = false }: { readonly isDigestSignupOpen?: boolean } = {},
): Promise<string> {
  await mkdir(INTEGRATION_BUILDS_DIRECTORY, { recursive: true });
  const outDirectory = await mkdtemp(join(INTEGRATION_BUILDS_DIRECTORY, 'lookup-'));
  await execFileAsync(
    process.execPath,
    [ASTRO_CLI, 'build', '--config', 'astro.lookup-fixture.config.ts', '--outDir', outDirectory],
    {
      cwd: WEB_PACKAGE_ROOT,
      timeout: BUILD_TIMEOUT_MILLIS,
      env: {
        PATH: process.env['PATH'] ?? '',
        HOME: process.env['HOME'] ?? '',
        ASTRO_TELEMETRY_DISABLED: '1',
        WEB_DATABASE_URL: webDatabaseUrl,
        SITE_ORIGIN: PUBLIC_ORIGIN,
        ...(isDigestSignupOpen ? { DIGEST_SIGNUP_OPEN: 'true' } : {}),
      },
    },
  );
  return outDirectory;
}

export interface RunningServer {
  readonly origin: string;
  /** Everything the child printed, both streams, in order received. */
  readonly output: () => string;
  readonly stop: () => Promise<void>;
}

export interface PostedPage {
  readonly status: number;
  readonly headers: Headers;
  readonly html: string;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, LOOPBACK, () => {
      const address = probe.address();
      probe.close(() => {
        if (address === null || typeof address === 'string') {
          reject(new Error('no port'));
          return;
        }
        resolve(address.port);
      });
    });
  });
}

export async function startServer(
  outDirectory: string,
  scenario: LookupFixtureScenario,
  webDatabaseUrl: string,
  extraEnvironment: Readonly<Record<string, string>> = {},
): Promise<RunningServer> {
  const port = await freePort();
  const chunks: string[] = [];
  const child: ChildProcess = spawn(process.execPath, [SERVE_WEB, outDirectory], {
    cwd: WEB_PACKAGE_ROOT,
    // Only what the server needs: no owner DATABASE_URL, no TEST_DATABASE_URL.
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: process.env['HOME'] ?? '',
      HOST: LOOPBACK,
      PORT: String(port),
      WEB_DATABASE_URL: webDatabaseUrl,
      LOOKUP_FIXTURE_SCENARIO: scenario,
      ...extraEnvironment,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`the ${scenario} server did not start:\n${chunks.join('')}`)),
      SERVER_START_TIMEOUT_MILLIS,
    );
    const onData = (data: Buffer): void => {
      chunks.push(data.toString('utf8'));
      if (LISTENING_LINE.test(chunks.join(''))) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`the ${scenario} server exited with ${code}:\n${chunks.join('')}`));
    });
  });
  return {
    origin: `http://${LOOPBACK}:${port}`,
    output: () => chunks.join(''),
    stop: async () => {
      child.kill('SIGTERM');
      await exited;
    },
  };
}

/**
 * A form POST as it reaches Node behind Caddy: the public Host and the X-Forwarded-* headers Caddy
 * sets. node:http, not fetch, so Host is ours and no Sec-Fetch-* header is added: exactly what a
 * browser without Fetch Metadata (Safari before 16.4) sends.
 */
export function postBehindProxy(
  server: RunningServer,
  path: string,
  body: string,
  browserHeaders: Readonly<Record<string, string>> = {},
): Promise<PostedPage> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      `${server.origin}${path}`,
      {
        method: 'POST',
        headers: {
          host: SITE_HOSTNAME,
          'x-forwarded-host': SITE_HOSTNAME,
          'x-forwarded-proto': 'https',
          'x-forwarded-for': VISITOR_ADDRESS,
          'content-type': 'application/x-www-form-urlencoded',
          ...browserHeaders,
        },
      },
      (response) => {
        const parts: Buffer[] = [];
        response.on('data', (part: Buffer) => parts.push(part));
        response.on('error', reject);
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: new Headers(
              Object.entries(response.headersDistinct).flatMap(([name, values]) =>
                (values ?? []).map((value): [string, string] => [name, value]),
              ),
            ),
            html: Buffer.concat(parts).toString('utf8'),
          }),
        );
      },
    );
    request.on('error', reject);
    request.end(body);
  });
}

/** pino lines parsed, minus their wall-clock `time` (an ISO time can match a coordinate digit run). */
export function parseLogLines(output: string): readonly Readonly<Record<string, unknown>>[] {
  return output
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('a log line is not a JSON object');
      }
      const { time: _time, ...rest } = Object.fromEntries(Object.entries(parsed));
      return rest;
    });
}

/** The output with pino's `time` and Astro's leading clock removed, for fragment scans. */
export function scannableOutput(output: string): string {
  return output
    .split('\n')
    .map((line) => line.replace(/"time":"[^"]*"/, '').replace(/^\d{2}:\d{2}:\d{2} /, ''))
    .join('\n');
}
