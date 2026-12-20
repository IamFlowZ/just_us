import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type AdapterHandler,
  ALLOWED_METHODS,
  createWebServer,
  parseRequestPath,
  resolveStaticFile,
} from './serve-web.js';

const CLIENT = mkdtempSync(join(tmpdir(), 'serve-web-'));
mkdirSync(join(CLIENT, 'lookup'));
mkdirSync(join(CLIENT, '_astro'));
writeFileSync(join(CLIENT, 'index.html'), '<p>home</p>');
writeFileSync(join(CLIENT, '404.html'), '<p>not found</p>');
writeFileSync(join(CLIENT, 'lookup', 'index.html'), '<p>form</p>');
writeFileSync(join(CLIENT, '_astro', 'a.css'), 'body{}');

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
  );
});

/** Starts a server whose adapter records what reached it and answers 200, or calls next. */
async function start(adapterAnswers: boolean) {
  const reached: string[] = [];
  const handler: AdapterHandler = (request, response, next) => {
    reached.push(`${request.method} ${request.url}`);
    if (adapterAnswers) {
      response.writeHead(200).end('adapter');
    } else {
      next();
    }
  };
  const server = createWebServer(handler, { clientDirectory: CLIENT });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const send = (method: string, path: string) =>
    new Promise<{ status: number; headers: string; body: string }>((resolve, reject) => {
      const request = httpRequest({ host: '127.0.0.1', port, method, path }, (response) => {
        const parts: Buffer[] = [];
        response.on('data', (part: Buffer) => parts.push(part));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.rawHeaders.join('\n'),
            body: Buffer.concat(parts).toString('utf8'),
          }),
        );
      });
      request.on('error', reject);
      request.end();
    });
  return { reached, send };
}

const QUERY = '?address=200%20W%20Washington%20St';

describe('createWebServer (review MAJOR 1)', () => {
  it.each(['TRACE', 'PROPFIND', 'PURGE', 'MKCOL'])(
    'answers %s with a bare 405 before the adapter sees it',
    async (method) => {
      const { reached, send } = await start(true);
      const reply = await send(method, `/lookup/results${QUERY}`);
      expect(reply.status).toBe(405);
      expect(reply.body).toBe('');
      expect(reply.headers).not.toMatch(/washington|address=/i);
      expect(reached).toEqual([]);
    },
  );

  it("never lets TRACK (Node's parser answers 400) or CONNECT (the tunnel is closed) reach the adapter", async () => {
    const { reached, send } = await start(true);
    const track = await send('TRACK', `/lookup/results${QUERY}`);
    expect(track.status).toBe(400);
    expect(track.headers).not.toMatch(/washington|address=/i);
    await expect(send('CONNECT', `/lookup/results${QUERY}`)).rejects.toThrow();
    expect(reached).toEqual([]);
  });

  it('passes every method `new Request` accepts to the adapter', async () => {
    const { reached, send } = await start(true);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      expect((await send(method, '/lookup/results')).status, method).toBe(200);
    }
    expect(reached).toHaveLength(5);
    for (const method of ALLOWED_METHODS) {
      expect(() => new Request('http://localhost/', { method })).not.toThrow();
    }
  });

  it('serves static files for GET and HEAD, directories through index.html, slash or not', async () => {
    const { reached, send } = await start(true);
    expect((await send('GET', '/')).body).toBe('<p>home</p>');
    expect((await send('GET', `/lookup${QUERY}`)).body).toBe('<p>form</p>');
    expect((await send('GET', '/lookup/')).body).toBe('<p>form</p>');
    const asset = await send('GET', '/_astro/a.css');
    expect(asset.headers).toContain('immutable');
    expect((await send('HEAD', '/lookup')).body).toBe('');
    expect(reached).toEqual([]);
  });

  it('gives what the adapter does not route the 404 page', async () => {
    const { send } = await start(false);
    const reply = await send('GET', `/nope${QUERY}`);
    expect([reply.status, reply.body]).toEqual([404, '<p>not found</p>']);
  });

  it('refuses a URL that does not decode with a bare 400', async () => {
    const { reached, send } = await start(true);
    const reply = await send('GET', '/%E0%A4%A');
    expect([reply.status, reply.body]).toEqual([400, '']);
    expect(reached).toEqual([]);
  });
});

describe('parseRequestPath and resolveStaticFile', () => {
  it('decode safely and never leave the client directory', () => {
    expect(parseRequestPath('/a%20b?x=1')).toBe('/a b');
    expect(parseRequestPath('*')).toBeUndefined();
    expect(parseRequestPath('/%00')).toBeUndefined();
    expect(resolveStaticFile(CLIENT, '/../../etc/passwd')).toBeUndefined();
    expect(resolveStaticFile(CLIENT, '/lookup')).toBe(join(CLIENT, 'lookup', 'index.html'));
    expect(resolveStaticFile(CLIENT, '/lookup/results')).toBeUndefined();
  });
});
