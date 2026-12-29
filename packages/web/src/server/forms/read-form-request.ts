/**
 * The first checks every form route makes, in order: URL, method, type, size, form data. Pulled out of
 * the lookup handler for the subscribe route (M4-01), so both refuse the same requests the same way.
 */
import { declaresOversizedBody, isBodyLimitError } from '../oversized-body.js';

/** The request types a form route refuses. The first two are answered with a 303 to a page with a form. */
export const FORM_REQUEST_REFUSALS = [
  'method-redirect',
  'query-rejected',
  'method-not-allowed',
  'unsupported-content-type',
  'body-too-large',
  'malformed-form',
] as const;
export type FormRequestRefusal = (typeof FORM_REQUEST_REFUSALS)[number];

export type FormRequestRead =
  | { readonly kind: 'form'; readonly formData: FormData }
  | { readonly kind: FormRequestRefusal };

const REDIRECTED_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);
const ACCEPTED_METHOD = 'POST';
const FORM_CONTENT_TYPES: ReadonlySet<string> = new Set([
  'application/x-www-form-urlencoded',
  'multipart/form-data',
]);

/** The media type of a Content-Type header, lower-cased, without parameters. */
function mediaTypeOf(contentType: string | null): string {
  return (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
}

/** Never throws: a body that cannot be read is `malformed-form`, without the parser's error. */
export async function readFormRequest(
  request: Request,
  bodyLimitBytes: number,
): Promise<FormRequestRead> {
  // The query is only tested for emptiness, never read or logged.
  if (new URL(request.url).search !== '') {
    return { kind: 'query-rejected' };
  }
  if (REDIRECTED_METHODS.has(request.method)) {
    return { kind: 'method-redirect' };
  }
  if (request.method !== ACCEPTED_METHOD) {
    return { kind: 'method-not-allowed' };
  }
  if (!FORM_CONTENT_TYPES.has(mediaTypeOf(request.headers.get('content-type')))) {
    return { kind: 'unsupported-content-type' };
  }
  if (declaresOversizedBody(request, bodyLimitBytes)) {
    return { kind: 'body-too-large' };
  }
  try {
    return { kind: 'form', formData: await request.formData() };
  } catch (error) {
    return { kind: isBodyLimitError(error) ? 'body-too-large' : 'malformed-form' };
  }
}
