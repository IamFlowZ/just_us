/**
 * The web image's entry (M2-10 §3.6): `node /app/serve-release.ts`. Pins the current release,
 * starts it through M2-09's `createWebServer` (the adapter runs in middleware mode, so entry.mjs
 * starts nothing), and drains in-flight requests on SIGTERM (nothing else handles the signal, so a
 * plain restart would drop an address lookup).
 *
 * Node builtins only (serve-web.ts is loaded at run time), and only erasable TypeScript: the web
 * image runs this file with Node's own type stripping, without the workspace sources or tsx.
 */
import { realpath } from 'node:fs/promises';
import { Server } from 'node:http';
import type { Socket } from 'node:net';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** > M2-09's 15 s lookup deadline, < compose stop_grace_period (25 s). */
export const DRAIN_TIMEOUT_MS = 20_000;
/** Where compose mounts the site; `current` is the symlink release-site swaps. */
export const DEFAULT_SITE_CURRENT = '/app/site/current';
/** Logged when the cap cut requests off, whichever of stop() and close() finishes first. */
export const DRAIN_TIMED_OUT_MESSAGE =
  'web server drain timed out; remaining connections closed' as const;
export const SERVE_RELEASE_EXIT_CODES = { ok: 0, failure: 1 } as const;

/** pino's numeric levels, so these lines read like every other line in the journal. */
const LOG_LEVEL_NUMBERS = { info: 30, warn: 40, error: 50 } as const;

export type LogRecord = Readonly<Record<string, string | number>>;

export interface DrainableServer {
  /** http.Server#close: stop accepting, wait for active requests. */
  readonly close: (callback: (error?: Error) => void) => void;
  readonly closeIdleConnections: () => void;
  /** The adapter's previewable.stop(): destroy every socket. */
  readonly stop: () => Promise<void>;
}

export interface GracefulShutdownOptions {
  readonly server: DrainableServer;
  readonly drainTimeoutMs: number;
  readonly exit: (code: number) => void;
  readonly schedule: (callback: () => void, ms: number) => void;
  /** One JSON line to stderr. Records never carry request data. */
  readonly log: (record: LogRecord) => void;
}

/**
 * On the first SIGTERM or SIGINT: close() and closeIdleConnections(), then wait for close or
 * drainTimeoutMs; on the timeout, stop() destroys the remaining sockets; then exit(0). A second
 * signal exits 1 at once. Returns the handler, which tests call directly.
 */
export function createGracefulShutdown(
  options: GracefulShutdownOptions,
): (signal: NodeJS.Signals) => void {
  let draining = false;
  let finished = false;
  // Set when the cap fires: stop() destroys the sockets and the server's own close callback may then
  // win the race, but the line must still say the drain was cut off.
  let timedOut = false;
  const finish = (code: number, record: LogRecord): void => {
    if (finished) {
      return;
    }
    finished = true;
    options.log(record);
    options.exit(code);
  };
  return (signal) => {
    if (draining) {
      finish(SERVE_RELEASE_EXIT_CODES.failure, {
        level: LOG_LEVEL_NUMBERS.warn,
        msg: 'web server stopped by a second signal before draining finished',
        signal,
      });
      return;
    }
    draining = true;
    options.log({
      level: LOG_LEVEL_NUMBERS.info,
      msg: 'web server draining',
      signal,
      drainTimeoutMs: options.drainTimeoutMs,
    });
    options.server.close((error) => {
      finish(
        SERVE_RELEASE_EXIT_CODES.ok,
        timedOut
          ? { level: LOG_LEVEL_NUMBERS.warn, msg: DRAIN_TIMED_OUT_MESSAGE }
          : {
              level: LOG_LEVEL_NUMBERS.info,
              msg: 'web server drained',
              ...(error === undefined ? {} : { closeError: error.message }),
            },
      );
    });
    options.server.closeIdleConnections();
    options.schedule(() => {
      if (finished) {
        return;
      }
      timedOut = true;
      options.server.stop().then(
        () =>
          finish(SERVE_RELEASE_EXIT_CODES.ok, {
            level: LOG_LEVEL_NUMBERS.warn,
            msg: DRAIN_TIMED_OUT_MESSAGE,
          }),
        (error: unknown) =>
          // stop() calls close() a second time, which reports "not running"; its sockets are
          // destroyed regardless, so this is still a clean exit, logged with the reason.
          finish(SERVE_RELEASE_EXIT_CODES.ok, {
            level: LOG_LEVEL_NUMBERS.warn,
            msg: DRAIN_TIMED_OUT_MESSAGE,
            stopError: error instanceof Error ? error.message : String(error),
          }),
      );
    }, options.drainTimeoutMs);
  };
}

/**
 * The adapter's entry in `mode: 'middleware'` (M2-09): entry.mjs exports `handler` and starts nothing.
 */
interface MiddlewareEntry {
  readonly handler: (...args: never[]) => unknown;
}

function isMiddlewareEntry(value: unknown): value is MiddlewareEntry {
  return (
    typeof value === 'object' &&
    value !== null &&
    'handler' in value &&
    typeof value.handler === 'function'
  );
}

/**
 * M2-09's `scripts/serve-web.ts`: `createWebServer(handler, { clientDirectory })` returns the HTTP
 * server that refuses methods outside GET/HEAD/POST/PUT/PATCH/DELETE/OPTIONS with a bare 405,
 * serves client/ and hands the rest to the adapter. Loaded at run time (not a static import): the
 * web image copies it next to this file, and this file must not depend on it to typecheck.
 */
interface ServeWebModule {
  readonly createWebServer: (
    handler: MiddlewareEntry['handler'],
    options: { readonly clientDirectory: string },
  ) => unknown;
}

function isServeWebModule(value: unknown): value is ServeWebModule {
  return (
    typeof value === 'object' &&
    value !== null &&
    'createWebServer' in value &&
    typeof value.createWebServer === 'function'
  );
}

/** createWebServer may return the http.Server itself or an object carrying it as `server`. */
function asHttpServer(value: unknown): Server {
  if (value instanceof Server) {
    return value;
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'server' in value &&
    value.server instanceof Server
  ) {
    return value.server;
  }
  throw new Error('createWebServer() did not return a node:http Server');
}

/** Where serve-web.ts lives: next to this file (the image copies both to /app); overridable for tests. */
export function serveWebModulePath(
  environment: Readonly<Record<string, string | undefined>>,
): string {
  return (
    environment['SERVE_WEB_MODULE'] ?? fileURLToPath(new URL('./serve-web.ts', import.meta.url))
  );
}

const DEFAULT_PORT = 4321;
const DEFAULT_HOST = '127.0.0.1';

function writeLogLine(record: LogRecord): void {
  process.stderr.write(`${JSON.stringify({ time: new Date().toISOString(), ...record })}\n`);
}

async function main(): Promise<void> {
  const siteCurrent = process.env['SITE_CURRENT'] ?? DEFAULT_SITE_CURRENT;
  // realpath pins the release: later swaps of `current` never move a running server, and the
  // lazily imported server/chunks/* always come from the same release as entry.mjs.
  const releaseDirectory = await realpath(siteCurrent);
  const serveWeb: unknown = await import(pathToFileURL(serveWebModulePath(process.env)).href);
  if (!isServeWebModule(serveWeb)) {
    throw new Error('serve-web module does not export createWebServer()');
  }
  const entry: unknown = await import(
    pathToFileURL(join(releaseDirectory, 'server', 'entry.mjs')).href
  );
  if (!isMiddlewareEntry(entry)) {
    throw new Error(`${releaseDirectory}/server/entry.mjs does not export a middleware handler`);
  }
  const httpServer = asHttpServer(
    serveWeb.createWebServer(entry.handler, { clientDirectory: join(releaseDirectory, 'client') }),
  );
  // Tracked here so the drain cap can destroy whatever is still open.
  const sockets = new Set<Socket>();
  httpServer.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  const done = new Promise<void>((resolve, reject) => {
    httpServer.once('close', () => resolve());
    httpServer.once('error', reject);
  });
  const shutdown = createGracefulShutdown({
    server: {
      close: (callback) => httpServer.close(callback),
      closeIdleConnections: () => httpServer.closeIdleConnections(),
      stop: () =>
        new Promise<void>((resolve, reject) => {
          httpServer.close((error) => (error === undefined ? resolve() : reject(error)));
          for (const socket of sockets) {
            socket.destroy();
          }
        }),
    },
    drainTimeoutMs: DRAIN_TIMEOUT_MS,
    exit: (code) => process.exit(code),
    schedule: (callback, ms) => {
      setTimeout(callback, ms).unref();
    },
    log: writeLogLine,
  });
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  const logStarted = (): void =>
    writeLogLine({
      level: LOG_LEVEL_NUMBERS.info,
      msg: 'web server started',
      release: basename(releaseDirectory),
    });
  if (httpServer.listening) {
    logStarted();
  } else {
    httpServer.once('listening', logStarted);
    const port = Number(process.env['PORT'] ?? DEFAULT_PORT);
    httpServer.listen(port, process.env['HOST'] ?? DEFAULT_HOST);
  }
  done.catch((error: unknown) => {
    writeLogLine({
      level: LOG_LEVEL_NUMBERS.error,
      msg: 'web server failed',
      error: error instanceof Error ? error.message : String(error),
    });
    process.exit(SERVE_RELEASE_EXIT_CODES.failure);
  });
}

const isEntryPoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntryPoint) {
  main().catch((error: unknown) => {
    writeLogLine({
      level: LOG_LEVEL_NUMBERS.error,
      msg: 'web server could not start',
      error: error instanceof Error ? error.message : String(error),
    });
    process.exit(SERVE_RELEASE_EXIT_CODES.failure);
  });
}
