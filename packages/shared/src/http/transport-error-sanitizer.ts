import type { HostPolicy } from './host-policy.js';

/** Replaces every query secret found in a transport error's text. Contains no `?` and no `=`. */
export const QUERY_WITHHELD_MARKER = '[query withheld]' as const;

/** Parameter values shorter than this are not treated as secrets (a `1` or `en` would shred messages). */
export const MIN_QUERY_VALUE_SECRET_LENGTH = 3;

/** Cause chains deeper than this are cut on copy (also how a cyclic `cause` terminates); matches the logger. */
export const MAX_SANITIZED_CAUSE_DEPTH = 8;

/** `name` of the copy made from a thrown value that is not an Error. */
const NON_ERROR_NAME = 'NonError';

/** `name` used when a foreign error's own `name` is not a readable string. */
const FALLBACK_ERROR_NAME = 'Error';

/** Constructor input for {@link SanitizedTransportError}. */
export interface SanitizedTransportErrorInput {
  readonly name: string;
  readonly code: string | undefined;
  readonly message: string;
  /** Already sanitised; undefined means no cause. */
  readonly cause: unknown;
  /** Already sanitised. When the original had no string stack: `${name}: ${message}`, with no frames. */
  readonly stack: string;
}

/**
 * A log-safe stand-in for a foreign error from a private host's transport: the original's `name`, string `code`
 * (e.g. `ECONNREFUSED`), message and stack with the query secrets removed, and a sanitised `cause`. Not a
 * JustUsError: its `code` is the runtime's, not one of ours.
 */
export class SanitizedTransportError extends Error {
  readonly code: string | undefined;

  constructor(input: SanitizedTransportErrorInput) {
    super(input.message, input.cause === undefined ? undefined : { cause: input.cause });
    this.name = input.name;
    this.code = input.code;
    this.stack = input.stack;
  }
}

/** Escapes `text` for use as a literal inside a RegExp (the `lib` is ES2023: no `RegExp.escape`). */
function escapeRegExpLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
}

/** `decodeURIComponent`, or null when `text` holds a malformed escape (URIError). */
function safePercentDecode(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

/** `encodeURIComponent`, or null when `text` holds a lone surrogate (URIError). */
function safePercentEncode(text: string): string | null {
  try {
    return encodeURIComponent(text);
  } catch {
    return null;
  }
}

/** Form-decoding as URLSearchParams reads it for the whole search: `+` is a space. */
function decodeFormText(text: string): string | null {
  return safePercentDecode(text.replaceAll('+', ' '));
}

/** The value of a raw `name=value` pair as written, and as URLSearchParams decodes it. */
function readParameterValueForms(rawPair: string): readonly string[] {
  const separatorIndex = rawPair.indexOf('=');
  if (separatorIndex === -1) {
    return [];
  }
  const rawValue = rawPair.slice(separatorIndex + 1);
  // URLSearchParams decodes leniently (malformed escapes stay, invalid UTF-8 becomes U+FFFD); it never throws.
  const decodedValue = new URLSearchParams(`v=${rawValue}`).get('v') ?? '';
  const percentEncodedValue = safePercentEncode(decodedValue);
  return [rawValue, decodedValue, ...(percentEncodedValue === null ? [] : [percentEncodedValue])];
}

/**
 * The strings a transport error must not contain for `url`, longest first, deduplicated, never empty strings:
 * - `url.search` raw (`?x=-86.1&y=39.7`) and without its `?`;
 * - the same, percent-decoded with `+` read as a space (skipped if decoding throws URIError);
 * - for each parameter value: the raw value as written in the search, the decoded value (URLSearchParams
 *   semantics), and `encodeURIComponent(decoded)` (the `%20` spelling, since URLSearchParams writes `+`).
 * Every form except the raw `?…` search must be at least MIN_QUERY_VALUE_SECRET_LENGTH long, so a `1` or an
 * `en` never shreds a message. Parameter names are not secrets. No query means [].
 */
export function collectQuerySecrets(url: URL): readonly string[] {
  const search = url.search;
  if (search === '') {
    return [];
  }
  const searchWithoutMark = search.slice(1);
  const decodedSearch = decodeFormText(search);
  const decodedSearchWithoutMark = decodeFormText(searchWithoutMark);
  const searchForms = [
    searchWithoutMark,
    ...(decodedSearch === null ? [] : [decodedSearch]),
    ...(decodedSearchWithoutMark === null ? [] : [decodedSearchWithoutMark]),
  ];
  const valueForms = searchWithoutMark.split('&').flatMap(readParameterValueForms);
  const candidates = [...searchForms, ...valueForms].filter(
    (candidate) => candidate.length >= MIN_QUERY_VALUE_SECRET_LENGTH,
  );
  const unique = [...new Set([search, ...candidates])];
  // Longest first so the alternation in stripQuerySecrets prefers the widest match; ties keep a stable order.
  return Object.freeze(
    unique.toSorted((left, right) => right.length - left.length || (left < right ? -1 : 1)),
  );
}

/**
 * `text` with every case-insensitive occurrence of any secret replaced by QUERY_WITHHELD_MARKER. Longest secrets are
 * matched first, in one left-to-right pass (a single alternation of escaped literals, flags `gi`). Case-insensitive
 * because percent-escapes vary in case (`%2C` / `%2c`). With no secrets, `text` comes back unchanged.
 */
export function stripQuerySecrets(text: string, secrets: readonly string[]): string {
  const nonEmptySecrets = secrets.filter((secret) => secret !== '');
  if (nonEmptySecrets.length === 0) {
    return text;
  }
  const longestFirst = nonEmptySecrets.toSorted((left, right) => right.length - left.length);
  const pattern = new RegExp(longestFirst.map(escapeRegExpLiteral).join('|'), 'gi');
  return text.replace(pattern, QUERY_WITHHELD_MARKER);
}

/** Reads `object[key]`, or undefined when a getter or proxy trap throws. */
function readPropertySafely(object: object, key: PropertyKey): unknown {
  try {
    return Reflect.get(object, key);
  } catch {
    return undefined;
  }
}

function readStringProperty(object: object, key: PropertyKey): string | undefined {
  const value = readPropertySafely(object, key);
  return typeof value === 'string' ? value : undefined;
}

/** `String(value)`, falling back to the Object.prototype tag (as serializeError does) when that throws. */
function describeNonError(value: unknown): string {
  try {
    return String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

function copyErrorAtDepth(
  error: Error,
  secrets: readonly string[],
  depth: number,
  visited: ReadonlySet<object>,
): SanitizedTransportError {
  const name = readStringProperty(error, 'name') ?? FALLBACK_ERROR_NAME;
  const message = stripQuerySecrets(readStringProperty(error, 'message') ?? '', secrets);
  const originalStack = readStringProperty(error, 'stack');
  const rawCause = readPropertySafely(error, 'cause');
  const nextVisited = new Set([...visited, error]);
  const causeIsRevisit =
    typeof rawCause === 'object' && rawCause !== null && nextVisited.has(rawCause);
  const cause =
    rawCause === undefined || depth >= MAX_SANITIZED_CAUSE_DEPTH || causeIsRevisit
      ? undefined
      : sanitizeAtDepth(rawCause, secrets, depth + 1, nextVisited);
  return new SanitizedTransportError({
    name,
    code: readStringProperty(error, 'code'),
    message,
    cause,
    stack:
      originalStack === undefined
        ? `${name}: ${message}`
        : stripQuerySecrets(originalStack, secrets),
  });
}

function sanitizeAtDepth(
  thrown: unknown,
  secrets: readonly string[],
  depth: number,
  visited: ReadonlySet<object>,
): unknown {
  if (thrown instanceof Error) {
    return copyErrorAtDepth(thrown, secrets, depth, visited);
  }
  if (typeof thrown === 'string') {
    return stripQuerySecrets(thrown, secrets);
  }
  if ((typeof thrown === 'object' && thrown !== null) || typeof thrown === 'function') {
    const message = stripQuerySecrets(describeNonError(thrown), secrets);
    return new SanitizedTransportError({
      name: NON_ERROR_NAME,
      code: undefined,
      message,
      cause: undefined,
      stack: `${NON_ERROR_NAME}: ${message}`,
    });
  }
  // undefined, null, number, boolean, bigint, symbol: nothing in them can carry a query.
  return thrown;
}

/**
 * Pure; never mutates `thrown` or any link of its chain.
 * - Error → SanitizedTransportError (name, string code, stripped message and stack, sanitised cause, recursively;
 *   the link at depth MAX_SANITIZED_CAUSE_DEPTH gets no cause, exactly where serializeError stops; a revisited
 *   link ends the chain);
 * - string → stripped string;
 * - other objects → SanitizedTransportError named 'NonError' with the stripped String(value) (Object.prototype
 *   toString fallback, as in serializeError);
 * - undefined, null, number, boolean, bigint, symbol → returned as is (they cannot carry a query).
 * With no secrets, every value comes back by reference (nothing to hide, nothing copied).
 */
export function sanitizeThrownValue(thrown: unknown, secrets: readonly string[]): unknown {
  if (secrets.length === 0) {
    return thrown;
  }
  return sanitizeAtDepth(thrown, secrets, 0, new Set());
}

/** The identity sanitiser: hosts that may log their query, and URLs with nothing to hide. */
function keepThrownValue(thrown: unknown): unknown {
  return thrown;
}

/**
 * The per-request sanitiser the client uses: the identity function when `policy.logQueryString` is true or the
 * URL has no query, else `(thrown) => sanitizeThrownValue(thrown, collectQuerySecrets(url))` with the secrets
 * collected once.
 */
export function createFailureSanitizer(
  url: URL,
  policy: Pick<HostPolicy, 'logQueryString'>,
): (thrown: unknown) => unknown {
  if (policy.logQueryString) {
    return keepThrownValue;
  }
  const secrets = collectQuerySecrets(url);
  if (secrets.length === 0) {
    return keepThrownValue;
  }
  return (thrown: unknown): unknown => sanitizeThrownValue(thrown, secrets);
}
