/**
 * Stand-ins for serve-release's integration tests (M2-10). M2-09's `scripts/serve-web.ts` and the
 * middleware-mode entry.mjs are not on main yet, so the tests write modules with the same exports:
 * `createWebServer(handler, { clientDirectory })` (bare 405 outside the allowed methods, as M2-09
 * describes) and an entry exporting `handler(req, res, next)`.
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const STAND_IN_SERVE_WEB_SOURCE = `
import http from 'node:http';
const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
export function createWebServer(handler, { clientDirectory }) {
  if (typeof clientDirectory !== 'string') throw new Error('clientDirectory missing');
  return http.createServer((req, res) => {
    if (!ALLOWED_METHODS.has(req.method)) { res.writeHead(405); res.end(); return; }
    handler(req, res, () => { res.writeHead(404); res.end('not found'); });
  });
}
`;

/** An entry.mjs in middleware mode whose handler runs `body` with (req, res, next) in scope. */
export function middlewareEntrySource(body: string): string {
  return `export const handler = (req, res, next) => {\n${body}\n};\n`;
}

/** Writes the stand-in serve-web module into `directory`; returns its path for SERVE_WEB_MODULE. */
export async function writeStandInServeWeb(directory: string): Promise<string> {
  const path = join(directory, 'serve-web.mjs');
  await writeFile(path, STAND_IN_SERVE_WEB_SOURCE);
  return path;
}
