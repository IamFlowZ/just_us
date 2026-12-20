import { describe, expect, it } from 'vitest';
import {
  createGracefulShutdown,
  DRAIN_TIMEOUT_MS,
  type DrainableServer,
  type LogRecord,
  serveWebModulePath,
} from './serve-release.js';

interface Harness {
  readonly handler: (signal: NodeJS.Signals) => void;
  readonly calls: string[];
  readonly exits: number[];
  readonly logs: LogRecord[];
  readonly scheduled: { callback: () => void; ms: number }[];
  closeNow: (error?: Error) => void;
  readonly flush: () => Promise<void>;
}

function harness(stopOutcome: 'resolve' | 'reject' = 'resolve'): Harness {
  const calls: string[] = [];
  const exits: number[] = [];
  const logs: LogRecord[] = [];
  const scheduled: { callback: () => void; ms: number }[] = [];
  let pendingClose: ((error?: Error) => void) | undefined;
  const server: DrainableServer = {
    close: (callback) => {
      calls.push('close');
      pendingClose = callback;
    },
    closeIdleConnections: () => calls.push('closeIdleConnections'),
    stop: async () => {
      calls.push('stop');
      if (stopOutcome === 'reject') {
        throw new Error('Server is not running.');
      }
    },
  };
  const handler = createGracefulShutdown({
    server,
    drainTimeoutMs: DRAIN_TIMEOUT_MS,
    exit: (code) => exits.push(code),
    schedule: (callback, ms) => scheduled.push({ callback, ms }),
    log: (record) => logs.push(record),
  });
  return {
    handler,
    calls,
    exits,
    logs,
    scheduled,
    closeNow: (error) => pendingClose?.(error),
    flush: () => new Promise((resolve) => setImmediate(resolve)),
  };
}

describe('createGracefulShutdown', () => {
  it('closes, then closes idle connections, and schedules the drain deadline', () => {
    const h = harness();
    h.handler('SIGTERM');
    expect(h.calls).toEqual(['close', 'closeIdleConnections']);
    expect(h.scheduled.map((entry) => entry.ms)).toEqual([DRAIN_TIMEOUT_MS]);
    expect(h.exits).toEqual([]);
  });

  it('exits 0 as soon as the server closes, without waiting for the deadline', () => {
    const h = harness();
    h.handler('SIGTERM');
    h.closeNow();
    expect(h.exits).toEqual([0]);
    h.scheduled[0]?.callback();
    expect(h.calls).not.toContain('stop');
    expect(h.exits).toEqual([0]);
  });

  it('on the deadline: stop() then exit 0', async () => {
    const h = harness();
    h.handler('SIGINT');
    h.scheduled[0]?.callback();
    await h.flush();
    expect(h.calls).toEqual(['close', 'closeIdleConnections', 'stop']);
    expect(h.exits).toEqual([0]);
    expect(h.logs.at(-1)).toMatchObject({ msg: expect.stringContaining('timed out') });
  });

  it('on the deadline, a rejecting stop() still exits 0 and logs why', async () => {
    const h = harness('reject');
    h.handler('SIGTERM');
    h.scheduled[0]?.callback();
    await h.flush();
    expect(h.exits).toEqual([0]);
    expect(h.logs.at(-1)).toMatchObject({ stopError: 'Server is not running.' });
  });

  it('on the deadline, a close callback that wins the race still logs the time-out', () => {
    const h = harness();
    h.handler('SIGTERM');
    h.scheduled[0]?.callback();
    h.closeNow();
    expect(h.exits).toEqual([0]);
    expect(h.logs.at(-1)).toMatchObject({ msg: expect.stringContaining('drain timed out') });
  });

  it('a second signal exits 1 at once, and a later close does not exit again', () => {
    const h = harness();
    h.handler('SIGTERM');
    h.handler('SIGTERM');
    expect(h.exits).toEqual([1]);
    h.closeNow();
    expect(h.exits).toEqual([1]);
  });

  it('log records carry only the signal, timings and messages: no request data', () => {
    const h = harness();
    h.handler('SIGTERM');
    h.closeNow();
    const keys = new Set(h.logs.flatMap((record) => Object.keys(record)));
    expect([...keys].sort()).toEqual(['drainTimeoutMs', 'level', 'msg', 'signal']);
  });
});

describe('serveWebModulePath', () => {
  it('defaults to serve-web.ts next to serve-release.ts (both copied to /app in the image)', () => {
    expect(serveWebModulePath({})).toMatch(/\/scripts\/serve-web\.ts$/);
  });

  it('honours SERVE_WEB_MODULE (tests point it at a stand-in)', () => {
    expect(serveWebModulePath({ SERVE_WEB_MODULE: '/tmp/stand-in.mjs' })).toBe('/tmp/stand-in.mjs');
  });
});
