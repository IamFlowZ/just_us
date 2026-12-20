/**
 * serve-release against a request that never finishes, and against a swapped `current` (M2-10
 * tester). The drain is capped at DRAIN_TIMEOUT_MS: a hung request must not hold the container
 * past compose's 25 s stop grace period; and a swap after start must not move a running server.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRAIN_TIMEOUT_MS } from './serve-release.js';

const SERVE_RELEASE = fileURLToPath(new URL('./serve-release.ts', import.meta.url));
const COMPOSE_STOP_GRACE_MS = 25_000;

const entryFor = (marker: string): string => `
import http from 'node:http';
export function startServer() {
  const httpServer = http.createServer((req, res) => {
    if (req.url === '/hang') { return; }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(${JSON.stringify(marker)});
  });
  const sockets = new Set();
  httpServer.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  const closed = new Promise((resolve, reject) => { httpServer.on('close', resolve); httpServer.on('error', reject); });
  httpServer.listen(Number(process.env.PORT), process.env.HOST);
  return {
    server: {
      server: httpServer,
      stop: () => new Promise((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve(undefined)));
        for (const socket of sockets) socket.destroy();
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

async function start(
  siteCurrent: string,
  port: number,
): Promise<{ child: ChildProcess; exited: Promise<number | null>; stderr: () => string }> {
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

describe('serve-release edge cases with a real process', () => {
  let root = '';

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'just-us-serve-cap-'));
    for (const [name, marker] of [
      ['20261219T150000Z-aaaaaaa', 'release-one'],
      ['20261219T160000Z-bbbbbbb', 'release-two'],
    ] as const) {
      await mkdir(join(root, 'releases', name, 'server'), { recursive: true });
      await writeFile(join(root, 'releases', name, 'server', 'entry.mjs'), entryFor(marker));
    }
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('a request that never completes is cut off at the 20 s cap, before compose would SIGKILL', async () => {
    expect(DRAIN_TIMEOUT_MS).toBeLessThan(COMPOSE_STOP_GRACE_MS);
    const current = join(root, 'current-hang');
    await symlink(join('releases', '20261219T150000Z-aaaaaaa'), current);
    const port = await freePort();
    const running = await start(current, port);
    const hung = get(port, '/hang').catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const signalledAt = Date.now();
    running.child.kill('SIGTERM');
    const code = await running.exited;
    const elapsed = Date.now() - signalledAt;
    expect(code).toBe(0);
    expect(elapsed).toBeGreaterThanOrEqual(DRAIN_TIMEOUT_MS - 500);
    expect(elapsed).toBeLessThan(COMPOSE_STOP_GRACE_MS);
    // The client sees a reset or an aborted response, not a hang.
    expect(await hung).toBeDefined();
    // DEFECT (minor): stop() destroys the sockets, the server's own close callback then wins the
    // race and the line says "drained", so operators cannot tell a cut-off request from a clean drain.
    expect.soft(running.stderr()).toContain('drain timed out');
  }, 40_000);

  it('swapping current after start does not move the running server; a restart picks it up', async () => {
    const current = join(root, 'current-pinned');
    await symlink(join('releases', '20261219T150000Z-aaaaaaa'), current);
    const port = await freePort();
    const running = await start(current, port);
    expect((await get(port, '/')).body).toBe('release-one');
    const temporary = join(root, 'current-pinned.next');
    await symlink(join('releases', '20261219T160000Z-bbbbbbb'), temporary);
    await rename(temporary, current);
    expect((await get(port, '/')).body).toBe('release-one');
    running.child.kill('SIGTERM');
    expect(await running.exited).toBe(0);

    const second = await start(current, port);
    expect((await get(port, '/')).body).toBe('release-two');
    second.child.kill('SIGTERM');
    expect(await second.exited).toBe(0);
  }, 30_000);
});
