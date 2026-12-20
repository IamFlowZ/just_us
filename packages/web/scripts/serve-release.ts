/**
 * The web image's entry (M2-10 §3.6): `node /app/serve-release.ts`. Pins the current release,
 * starts the Astro node adapter's standalone server, and drains in-flight requests on SIGTERM
 * (the adapter installs no signal handler, so a plain restart would drop an address lookup).
 *
 * Node builtins only, and only erasable TypeScript: the web image runs this file with Node's own
 * type stripping, without the workspace sources or tsx.
 */
import { realpath } from 'node:fs/promises';
import type { Server } from 'node:http';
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

/** The part of the adapter's entry.mjs this wrapper uses (`startServer`, @astrojs/node 11). */
interface StandaloneEntry {
  readonly startServer: () => {
    readonly server: { readonly server: Server; readonly stop: () => Promise<void> };
    readonly done: Promise<unknown>;
  };
}

function isStandaloneEntry(value: unknown): value is StandaloneEntry {
  return (
    typeof value === 'object' &&
    value !== null &&
    'startServer' in value &&
    typeof value.startServer === 'function'
  );
}

function writeLogLine(record: LogRecord): void {
  process.stderr.write(`${JSON.stringify({ time: new Date().toISOString(), ...record })}\n`);
}

async function main(): Promise<void> {
  const siteCurrent = process.env['SITE_CURRENT'] ?? DEFAULT_SITE_CURRENT;
  // realpath pins the release: later swaps of `current` never move a running server, and the
  // lazily imported server/chunks/* always come from the same release as entry.mjs.
  const releaseDirectory = await realpath(siteCurrent);
  process.env['ASTRO_NODE_AUTOSTART'] = 'disabled';
  const entry: unknown = await import(
    pathToFileURL(join(releaseDirectory, 'server', 'entry.mjs')).href
  );
  if (!isStandaloneEntry(entry)) {
    throw new Error(`${releaseDirectory}/server/entry.mjs does not export startServer()`);
  }
  const { server, done } = entry.startServer();
  const shutdown = createGracefulShutdown({
    server: {
      close: (callback) => server.server.close(callback),
      closeIdleConnections: () => server.server.closeIdleConnections(),
      stop: () => server.stop(),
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
  if (server.server.listening) {
    logStarted();
  } else {
    server.server.once('listening', logStarted);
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
