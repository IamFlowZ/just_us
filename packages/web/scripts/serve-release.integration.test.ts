/**
 * Drain on SIGTERM with a real process (M2-10 §8.1). M2-09's lookup fixture build is not on main
 * yet, so the release here is a stand-in entry.mjs with the adapter's startServer() shape
 * (@astrojs/node 11 standalone.js: `{ server: { server, stop }, done }`) and one slow route. The
 * real adapter entry is exercised by the local compose stack (deploy/laptop/local-stack.sh).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRAIN_TIMEOUT_MS } from './serve-release.js';

const SERVE_RELEASE = fileURLToPath(new URL('./serve-release.ts', import.meta.url));
const SLOW_RESPONSE_MS = 1_500;
const SLOW_BODY = 'complete page after the slow upstream';

/** A stand-in for the adapter's entry: same exports, plain node:http, a slow route. */
const STAND_IN_ENTRY = `
import http from 'node:http';
export function startServer() {
  const httpServer = http.createServer((req, res) => {
    if (req.url === '/slow') {
      setTimeout(() => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(${JSON.stringify(SLOW_BODY)}); }, ${SLOW_RESPONSE_MS});
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  const connections = new Set();
  httpServer.on('connection', (socket) => { connections.add(socket); socket.once('close', () => connections.delete(socket)); });
  const closed = new Promise((resolve, reject) => { httpServer.on('close', resolve); httpServer.on('error', reject); });
  httpServer.listen(Number(process.env.PORT), process.env.HOST);
  return {
    server: {
      server: httpServer,
      stop: () => new Promise((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve(undefined)));
        for (const socket of connections) socket.destroy();
      }),
    },
    done: closed,
  };
}
`;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() =>
        typeof address === 'object' && address !== null
          ? resolve(address.port)
          : reject(new Error('no port')),
      );
    });
  });
}

function get(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        body += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

interface Running {
  readonly child: ChildProcess;
  readonly exited: Promise<number | null>;
  readonly stderr: () => string;
}

async function start(siteCurrent: string, port: number): Promise<Running> {
  const child = spawn(process.execPath, [SERVE_RELEASE], {
    env: {
      PATH: process.env['PATH'] ?? '',
      SITE_CURRENT: siteCurrent,
      PORT: String(port),
      HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr?.setEncoding('utf8');
  const started = new Promise<void>((resolve, reject) => {
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
      if (stderr.includes('"web server started"')) {
        resolve();
      }
    });
    child.once('exit', () => reject(new Error(`serve-release exited early: ${stderr}`)));
  });
  const exited = new Promise<number | null>((resolve) =>
    child.once('exit', (code) => resolve(code)),
  );
  await started;
  return { child, exited, stderr: () => stderr };
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('serve-release drains on SIGTERM', () => {
  let root = '';
  let siteCurrent = '';

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'just-us-serve-'));
    const releaseServer = join(root, 'releases', '20261219T150000Z-aaaaaaa', 'server');
    await mkdir(releaseServer, { recursive: true });
    await writeFile(join(releaseServer, 'entry.mjs'), STAND_IN_ENTRY);
    siteCurrent = join(root, 'current');
    await symlink(join('releases', '20261219T150000Z-aaaaaaa'), siteCurrent);
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('completes the in-flight request, refuses new connections, and exits 0', async () => {
    const port = await freePort();
    const running = await start(siteCurrent, port);
    expect(running.stderr()).toContain('"release":"20261219T150000Z-aaaaaaa"');
    const inFlight = get(port, '/slow');
    await delay(200);
    running.child.kill('SIGTERM');
    await delay(100);
    await expect(get(port, '/')).rejects.toThrow(/ECONNREFUSED/);
    expect(await inFlight).toEqual({ status: 200, body: SLOW_BODY });
    const startedWaiting = Date.now();
    expect(await running.exited).toBe(0);
    expect(Date.now() - startedWaiting).toBeLessThan(DRAIN_TIMEOUT_MS);
    expect(running.stderr()).toContain('"web server drained"');
  }, 30_000);

  it('a second signal during the drain exits 1', async () => {
    const port = await freePort();
    const running = await start(siteCurrent, port);
    const inFlight = get(port, '/slow').catch((error: unknown) => error);
    await delay(200);
    running.child.kill('SIGTERM');
    await delay(100);
    running.child.kill('SIGTERM');
    expect(await running.exited).toBe(1);
    await inFlight;
  }, 30_000);

  it('exits 1 with a log line when the release has no entry', async () => {
    const empty = join(root, 'empty-current');
    await mkdir(join(root, 'releases', 'empty'), { recursive: true });
    await symlink(join('releases', 'empty'), empty);
    const child = spawn(process.execPath, [SERVE_RELEASE], {
      env: { PATH: process.env['PATH'] ?? '', SITE_CURRENT: empty, PORT: String(await freePort()) },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    const code = await new Promise<number | null>((resolve) => child.once('exit', resolve));
    expect(code).toBe(1);
    expect(stderr).toContain('"web server could not start"');
  }, 30_000);
});
