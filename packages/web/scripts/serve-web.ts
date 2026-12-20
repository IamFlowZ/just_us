/**
 * The web server entry (M2-09 review, MAJOR 1). The Astro Node adapter runs in `middleware` mode, so
 * nothing starts on import, and this small server sits in front of it:
 *
 * - The adapter turns every request into a WHATWG `Request` before any of our code runs. `new Request`
 *   throws for TRACE, TRACK and CONNECT, and the adapter then prints `Could not render <url>` (query
 *   included, so possibly an address) to the console. Here every method outside ALLOWED_METHODS, and
 *   every URL that does not parse, gets a bare 405 or 400 before the adapter sees the request, so the
 *   request it receives can always be constructed. (Node's parser already answers unknown tokens such
 *   as TRACK with 400, and CONNECT is a tunnel request this server closes.)
 * - Static files (dist/client) are served here for GET and HEAD; everything else goes to the adapter;
 *   what the adapter does not route gets 404.html.
 * - Nothing here ever logs or echoes a request URL.
 *
 * Node builtins only and erasable TypeScript, so `node scripts/serve-web.ts <dist>` runs on Node 24
 * without tsx (M2-10's serve-release.ts wraps createWebServer).
 */
import { createReadStream, type Stats, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

/** What the adapter's `handler` export is in middleware mode. */
export type AdapterHandler = (
  request: IncomingMessage,
  response: ServerResponse,
  next: () => void,
) => Promise<void> | void;

/**
 * Methods the adapter may see: each constructs a `Request`, and the lookup route answers the ones it
 * does not accept (405 with Allow: POST). TRACE, TRACK and CONNECT are forbidden by the Fetch spec.
 */
export const ALLOWED_METHODS: ReadonlySet<string> = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
]);

const STATIC_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);
const ALLOW_HEADER_VALUE = 'GET, HEAD, POST';
/** Astro's hashed client assets never change under one name. */
const IMMUTABLE_PREFIX = '/_astro/';
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const NOT_FOUND_PAGE = '404.html';
const INDEX_PAGE = 'index.html';

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.webmanifest': 'application/manifest+json',
};

export interface WebServerOptions {
  /** dist/client: the prerendered pages and assets. */
  readonly clientDirectory: string;
}

/** A response with no body and no part of the request in it. */
function bare(
  response: ServerResponse,
  status: number,
  headers: Readonly<Record<string, string>> = {},
): void {
  response.writeHead(status, { 'Content-Length': '0', ...headers });
  response.end();
}

/** The decoded path of a request URL, or undefined when it does not parse or decode. */
export function parseRequestPath(url: string | undefined): string | undefined {
  if (url === undefined || !url.startsWith('/')) {
    return undefined;
  }
  try {
    const pathname = new URL(url, 'http://localhost').pathname;
    const decoded = decodeURIComponent(pathname);
    return decoded.includes('\0') ? undefined : decoded;
  } catch {
    return undefined;
  }
}

function fileStats(path: string): Stats | undefined {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}

/** The file under `root` a request path names (a file, or a directory's index.html); undefined otherwise. */
export function resolveStaticFile(root: string, requestPath: string): string | undefined {
  const base = normalize(root.endsWith(sep) ? root : `${root}${sep}`);
  const candidate = normalize(join(base, requestPath));
  if (!candidate.startsWith(base) && `${candidate}${sep}` !== base) {
    return undefined;
  }
  for (const path of [candidate, join(candidate, INDEX_PAGE), `${candidate}.html`]) {
    if (path.startsWith(base) && fileStats(path)?.isFile() === true) {
      return path;
    }
  }
  return undefined;
}

function sendFile(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  status: number,
  cacheControl: string | undefined,
): void {
  const size = fileStats(path)?.size ?? 0;
  response.writeHead(status, {
    'Content-Type': CONTENT_TYPES[extname(path)] ?? 'application/octet-stream',
    'Content-Length': String(size),
    ...(cacheControl === undefined ? {} : { 'Cache-Control': cacheControl }),
  });
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  createReadStream(path)
    .on('error', () => response.destroy())
    .pipe(response);
}

/**
 * The request listener: method and URL checks, then static files, then the adapter, then 404. Never
 * throws and never writes a request URL anywhere.
 */
export function createWebRequestListener(
  handler: AdapterHandler,
  options: WebServerOptions,
): (request: IncomingMessage, response: ServerResponse) => void {
  const notFoundPage = resolveStaticFile(options.clientDirectory, `/${NOT_FOUND_PAGE}`);
  const notFound = (request: IncomingMessage, response: ServerResponse): void => {
    if (response.headersSent) {
      response.end();
    } else if (notFoundPage === undefined) {
      bare(response, 404);
    } else {
      sendFile(request, response, notFoundPage, 404, undefined);
    }
  };
  return (request, response) => {
    const method = request.method ?? '';
    if (!ALLOWED_METHODS.has(method)) {
      bare(response, 405, { Allow: ALLOW_HEADER_VALUE });
      return;
    }
    const requestPath = parseRequestPath(request.url);
    if (requestPath === undefined) {
      bare(response, 400);
      return;
    }
    if (STATIC_METHODS.has(method)) {
      const file = resolveStaticFile(options.clientDirectory, requestPath);
      if (file !== undefined) {
        const cacheControl = requestPath.startsWith(IMMUTABLE_PREFIX)
          ? IMMUTABLE_CACHE_CONTROL
          : undefined;
        sendFile(request, response, file, 200, cacheControl);
        return;
      }
    }
    Promise.resolve()
      .then(() => handler(request, response, () => notFound(request, response)))
      .catch(() => {
        // The adapter's own handler already caught and answered; this only guards the promise.
        if (!response.headersSent) {
          bare(response, 500);
        } else {
          response.destroy();
        }
      });
  };
}

/** An http.Server in front of the adapter (not listening yet). */
export function createWebServer(handler: AdapterHandler, options: WebServerOptions): Server {
  const server = createServer(createWebRequestListener(handler, options));
  // CONNECT never becomes a request: Node emits 'connect'. Close the tunnel, saying nothing.
  server.on('connect', (_request: IncomingMessage, socket: { destroy: () => void }) => {
    socket.destroy();
  });
  return server;
}

const DEFAULT_PORT = 4321;
const DEFAULT_HOST = '127.0.0.1';

/** `node scripts/serve-web.ts <dist directory>`; HOST and PORT from the environment. */
async function main(): Promise<void> {
  const distDirectory = process.argv[2];
  if (distDirectory === undefined) {
    throw new Error('usage: serve-web.ts <dist directory> (HOST, PORT from the environment)');
  }
  const entry: { readonly handler?: unknown } = await import(
    pathToFileURL(join(distDirectory, 'server', 'entry.mjs')).href
  );
  if (typeof entry.handler !== 'function') {
    throw new Error('the server entry exports no handler: is the adapter in middleware mode?');
  }
  const handler = entry.handler as AdapterHandler;
  const port = Number(process.env['PORT'] ?? DEFAULT_PORT);
  const host = process.env['HOST'] ?? DEFAULT_HOST;
  const server = createWebServer(handler, { clientDirectory: join(distDirectory, 'client') });
  server.listen(port, host, () => {
    console.error(`Server listening on http://${host}:${port}`);
  });
  process.once('SIGTERM', () => server.close());
}

const isDirectRun = process.argv[1]?.endsWith('serve-web.ts') === true;
if (isDirectRun) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
