import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { assertNever } from '../assert-never.js';
import { formatSchemaIssues, summarizeSchemaIssues } from '../errors/schema-issues.js';
import { HttpFixtureInvalidError, HttpFixtureMissingError } from './http-errors.js';
import { CAPTURED_RESPONSE_HEADERS, type FetchFunction } from './http-types.js';

/** Bumped when the fixture file shape changes. */
export const FIXTURE_FORMAT_VERSION = 1;

/** How a recorded body is stored: UTF-8 text, base64 for binary, or none for bodiless responses. */
export const FIXTURE_BODY_ENCODINGS = ['utf8', 'base64', 'none'] as const;

/** One recorded exchange, as written by recordingFetch and read by replayFetch. */
export const recordedExchangeSchema = z.object({
  version: z.literal(FIXTURE_FORMAT_VERSION),
  /** ISO-8601. */
  recordedAt: z.string(),
  /** No request headers are ever recorded (API keys live there). */
  request: z.object({ method: z.string(), url: z.string() }),
  response: z.object({
    status: z.number().int(),
    /** CAPTURED_RESPONSE_HEADERS only. */
    headers: z.record(z.string(), z.string()),
    /** 'none' for 204/205/304 and redirects. */
    bodyEncoding: z.enum(FIXTURE_BODY_ENCODINGS),
    body: z.string(),
  }),
});

/** The parsed shape of a fixture file. */
export type RecordedExchange = z.output<typeof recordedExchangeSchema>;

const FIXTURE_SLUG_MAX_LENGTH = 80;
const FIXTURE_HASH_LENGTH = 12;
const DEFAULT_METHOD = 'GET';
const HTTP_STATUS_REDIRECT_MIN = 300;
const HTTP_STATUS_REDIRECT_MAX = 399;
/** Statuses recorded without a body: the null-body statuses, plus redirects (never parsed). */
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 103, 204, 205, 304]);
const FIXTURE_JSON_INDENT = 2;
const NON_SLUG_CHARACTERS = /[^a-z0-9]+/g;
const EDGE_DASHES = /^-+|-+$/g;

function toSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(NON_SLUG_CHARACTERS, '-')
    .replace(EDGE_DASHES, '')
    .slice(0, FIXTURE_SLUG_MAX_LENGTH)
    .replace(EDGE_DASHES, '');
}

/**
 * `${slug}.${hash}.json` where hash = first 12 hex chars of sha256(`${METHOD} ${url.href}`) and slug
 * is host + pathname lower-cased with runs of non [a-z0-9] → '-', trimmed, ≤ 80 chars. Both are
 * pure functions of method + URL, so replay needs no index and humans can still find a file by eye:
 *   api-congress-gov-v3-member-congress-119-in.3f9a1c2b4d5e.json
 */
export function fixtureFileName(method: string, url: URL): string {
  const normalizedMethod = method.toUpperCase();
  const hash = createHash('sha256')
    .update(`${normalizedMethod} ${url.href}`)
    .digest('hex')
    .slice(0, FIXTURE_HASH_LENGTH);
  return `${toSlug(`${url.host}${url.pathname}`)}.${hash}.json`;
}

function isBodilessStatus(status: number): boolean {
  return (
    NULL_BODY_STATUSES.has(status) ||
    (status >= HTTP_STATUS_REDIRECT_MIN && status <= HTTP_STATUS_REDIRECT_MAX)
  );
}

function encodeBody(
  bytes: Uint8Array,
): Pick<RecordedExchange['response'], 'bodyEncoding' | 'body'> {
  try {
    // fatal: true so binary never round-trips lossily; ignoreBOM keeps a BOM so bytes are identical.
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return { bodyEncoding: 'utf8', body: text };
  } catch (error) {
    if (error instanceof TypeError) {
      return { bodyEncoding: 'base64', body: Buffer.from(bytes).toString('base64') };
    }
    throw error;
  }
}

function capturedHeaderRecord(headers: Headers): Record<string, string> {
  return Object.fromEntries(
    CAPTURED_RESPONSE_HEADERS.flatMap((name): readonly (readonly [string, string])[] => {
      const value = headers.get(name);
      return value === null ? [] : [[name, value]];
    }),
  );
}

/** Options for {@link recordingFetch}. */
export interface RecordingFetchOptions {
  /** Created if missing; existing files for the same method + URL are overwritten. */
  readonly directory: string;
  /** Default: globalThis.fetch. */
  readonly fetch?: FetchFunction | undefined;
  /** Caller-supplied trimming (e.g. drop list items) applied before the file is written. */
  readonly trim?: ((exchange: RecordedExchange) => RecordedExchange) | undefined;
}

/**
 * Real fetch, then clone → read → write the fixture; the caller still receives the original
 * Response. Every completed response is recorded (any status); network failures are not. A dev tool
 * behind a CLI flag: never used in tests' network paths or in production runs.
 */
export function recordingFetch(options: RecordingFetchOptions): FetchFunction {
  const innerFetch: FetchFunction =
    options.fetch ?? ((url, init): Promise<Response> => globalThis.fetch(url, init));
  return async (url, init) => {
    const response = await innerFetch(url, init);
    const method = (init.method ?? DEFAULT_METHOD).toUpperCase();
    const bytes = new Uint8Array(await response.clone().arrayBuffer());
    const body: Pick<RecordedExchange['response'], 'bodyEncoding' | 'body'> =
      isBodilessStatus(response.status) || response.body === null
        ? { bodyEncoding: 'none', body: '' }
        : encodeBody(bytes);
    const exchange: RecordedExchange = {
      version: FIXTURE_FORMAT_VERSION,
      recordedAt: new Date().toISOString(),
      request: { method, url: url.href },
      response: {
        status: response.status,
        headers: capturedHeaderRecord(response.headers),
        ...body,
      },
    };
    const file = join(options.directory, fixtureFileName(method, url));
    const trimmed = recordedExchangeSchema.safeParse(
      options.trim === undefined ? exchange : options.trim(exchange),
    );
    if (!trimmed.success) {
      throw new HttpFixtureInvalidError({
        file,
        problem: `trim produced an invalid exchange: ${formatSchemaIssues(summarizeSchemaIssues(trimmed.error))}`,
      });
    }
    await mkdir(options.directory, { recursive: true });
    await writeFile(file, `${JSON.stringify(trimmed.data, null, FIXTURE_JSON_INDENT)}\n`, 'utf8');
    return response;
  };
}

/** Options for {@link replayFetch}. */
export interface ReplayFetchOptions {
  readonly directory: string;
}

function isFileNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

async function readRecordedExchange(
  file: string,
  method: string,
  url: URL,
): Promise<RecordedExchange> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (isFileNotFound(error)) {
      throw new HttpFixtureMissingError({ method, url: url.href, file });
    }
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new HttpFixtureInvalidError({ file, problem: 'not valid JSON', cause: error });
  }
  const parsed = recordedExchangeSchema.safeParse(json);
  if (!parsed.success) {
    throw new HttpFixtureInvalidError({
      file,
      problem: formatSchemaIssues(summarizeSchemaIssues(parsed.error)),
    });
  }
  const { request } = parsed.data;
  if (request.method.toUpperCase() !== method || request.url !== url.href) {
    throw new HttpFixtureInvalidError({
      file,
      problem: `recorded for ${request.method} ${request.url}, requested ${method} ${url.href}`,
    });
  }
  return parsed.data;
}

function decodeRecordedBody(response: RecordedExchange['response']): Uint8Array | null {
  switch (response.bodyEncoding) {
    case 'none':
      return null;
    case 'utf8':
      return new TextEncoder().encode(response.body);
    case 'base64':
      return new Uint8Array(Buffer.from(response.body, 'base64'));
    default:
      return assertNever(response.bodyEncoding, 'Unknown fixture body encoding');
  }
}

/**
 * Reads the fixture for method + URL and builds a Response (null body for 'none'); throws
 * HttpFixtureMissingError when there is none. Never touches the network. Because it is a plain
 * FetchFunction, the client's limiter, retries and parsing run unchanged over replayed responses.
 */
export function replayFetch(options: ReplayFetchOptions): FetchFunction {
  return async (url, init) => {
    if (init.signal?.aborted === true) {
      throw init.signal.reason;
    }
    const method = (init.method ?? DEFAULT_METHOD).toUpperCase();
    const file = join(options.directory, fixtureFileName(method, url));
    const exchange = await readRecordedExchange(file, method, url);
    return new Response(decodeRecordedBody(exchange.response), {
      status: exchange.response.status,
      headers: exchange.response.headers,
    });
  };
}
