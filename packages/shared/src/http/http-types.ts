import type { ZodType } from 'zod';
import type { Result } from '../result.js';

/** Response headers kept in meta and fixtures. Never Set-Cookie or anything auth-related. */
export const CAPTURED_RESPONSE_HEADERS = [
  'content-type',
  'content-length',
  'date',
  'etag',
  'last-modified',
  'cache-control',
  'location',
  'retry-after',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'cf-cache-status',
  'x-cache',
] as const;

/** One of {@link CAPTURED_RESPONSE_HEADERS}. */
export type CapturedResponseHeader = (typeof CAPTURED_RESPONSE_HEADERS)[number];

/** The allow-listed subset of a response's headers, lower-case names. */
export type CapturedHeaders = Readonly<Partial<Record<CapturedResponseHeader, string>>>;

/** What the caller learns about a completed exchange besides its body. Safe to log. */
export interface HttpResponseMeta {
  /** 'GET https://host/path' (+ '?query' only when the host policy has `logQueryString`). */
  readonly endpoint: string;
  readonly status: number;
  /** Allow-listed subset; never Set-Cookie or auth. */
  readonly headers: CapturedHeaders;
  /** ISO-8601 from the injected clock, when the response body finished. */
  readonly fetchedAt: string;
  /**
   * Hex sha256 over the decoded (post-gzip) bytes. null when the response had no body (304), and
   * in every miss from a host whose policy has `captureBodyPreview: false` (M1-12). Such a body can
   * echo the resident's address (a Census redirect or HTML error page), so its digest is
   * address-derived and must not reach an error's context or a log line. Successes keep their digest.
   */
  readonly bodySha256: string | null;
  readonly bodyBytes: number;
  /** Attempts used, including the one that produced this response. */
  readonly attempts: number;
  /** Wall time including rate-limit waits and backoff. */
  readonly totalDurationMs: number;
}

/** A parsed body and its metadata. */
export interface HttpSuccess<T> {
  readonly value: T;
  readonly meta: HttpResponseMeta;
}

/** Kinds of {@link HttpMiss}. */
export const HTTP_MISS_KINDS = ['not-modified', 'not-found', 'unexpected-content'] as const;

/** One of {@link HTTP_MISS_KINDS}. */
export type HttpMissKind = (typeof HTTP_MISS_KINDS)[number];

/** A completed exchange that yielded no usable body. Expected outcomes, hence a Result, not a throw. */
export type HttpMiss =
  | { readonly kind: 'not-modified'; readonly meta: HttpResponseMeta }
  | {
      readonly kind: 'not-found';
      readonly reason: 'status' | 'redirect';
      /** Redirect target (query stripped when the host policy hides query strings); null for 404/410. */
      readonly location: string | null;
      readonly meta: HttpResponseMeta;
    }
  | {
      readonly kind: 'unexpected-content';
      readonly expected: 'json' | 'xml';
      readonly contentType: string | null;
      /** ≤ 200 chars, whitespace-collapsed, address-scrubbed; withheld when the host policy says so. */
      readonly bodyPreview: string;
      readonly meta: HttpResponseMeta;
    };

/**
 * What `postJson` returns when the server refused the request with a non-retryable status whose JSON
 * body matched the caller's error schema (M4-02). Data, not an exception. The body can quote personal
 * data (Postmark's 406 names the address), so never log it.
 */
export interface HttpRejection<E> {
  readonly kind: 'rejected';
  readonly status: number;
  readonly body: E;
  readonly meta: HttpResponseMeta;
}

/** What `postJson` sends and how it reads the answer (M4-02). */
export interface PostJsonRequest<T, E> {
  /** Serialised with JSON.stringify. Never appears in an error, a log line or `meta`. */
  readonly body: unknown;
  /** Parses a 2xx body. */
  readonly schema: ZodType<T>;
  /** Parses the body of a non-retryable refusal; one that does not match throws HttpStatusError. */
  readonly rejectionSchema: ZodType<E>;
}

/** What `postJson` returns. */
export type HttpPostResult<T, E> = Result<HttpSuccess<T>, HttpMiss | HttpRejection<E>>;

/** What every `get*` helper returns. */
export type HttpResult<T> = Result<HttpSuccess<T>, HttpMiss>;

/** What the client needs from fetch. globalThis.fetch, recordingFetch and replayFetch all satisfy it. */
export type FetchFunction = (url: URL, init: RequestInit) => Promise<Response>;
