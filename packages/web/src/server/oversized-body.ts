/** How the on-demand routes recognise a request body over the server's limit (M2-09; M4-02). */

/** What the adapter's body limit throws (astro/dist/core/app/node.js limitAsyncIterable). */
const BODY_LIMIT_MESSAGE = /body size limit exceeded/i;
const MAX_CAUSE_DEPTH = 8;

/** True when Content-Length already says the body is over the limit. */
export function declaresOversizedBody(request: Request, limitBytes: number): boolean {
  const declared = Number(request.headers.get('content-length') ?? '');
  return Number.isFinite(declared) && declared > limitBytes;
}

/** True when `error` or a cause of it is the adapter's body-limit error. */
export function isBodyLimitError(error: unknown, depth = 0): boolean {
  if (!(error instanceof Error) || depth > MAX_CAUSE_DEPTH) {
    return false;
  }
  return BODY_LIMIT_MESSAGE.test(error.message) || isBodyLimitError(error.cause, depth + 1);
}
