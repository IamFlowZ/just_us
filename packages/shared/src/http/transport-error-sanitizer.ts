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
  const pattern = compileSecretPattern(secrets);
  return pattern === null ? text : text.replace(pattern, QUERY_WITHHELD_MARKER);
}

/** One alternation of the escaped secrets, longest first, flags `gi`; null when there is nothing to match. */
function compileSecretPattern(secrets: readonly string[]): RegExp | null {
  const nonEmptySecrets = [...new Set(secrets.filter((secret) => secret !== ''))];
  if (nonEmptySecrets.length === 0) {
    return null;
  }
  const longestFirst = nonEmptySecrets.toSorted((left, right) => right.length - left.length);
  return new RegExp(longestFirst.map(escapeRegExpLiteral).join('|'), 'gi');
}

/**
 * `message` of the copy when the original's own `message` cannot be read (a throwing getter or Proxy trap,
 * whose own error text could echo the URL and is never looked at).
 */
export const UNREADABLE_TRANSPORT_ERROR_MESSAGE = 'transport error (unreadable)' as const;

/** Description of a non-Error thrown value when neither `String(value)` nor the Object tag can be read. */
const UNDESCRIBABLE_VALUE = '[object Unknown]' as const;

/** A run of percent escapes, e.g. `%2C` or the UTF-8 bytes `%C3%A9`. */
const PERCENT_ESCAPE_RUN = /(?:%[0-9A-Fa-f]{2})+/g;
const PERCENT_ESCAPE = /%([0-9A-Fa-f]{2})/g;
const HEXADECIMAL_RADIX = 16;

/** Rounds of percent-decoding applied to a haystack: one for an echo, one for an echo of an echo. */
const PERCENT_DECODING_ROUNDS = 2;

/**
 * Non-fatal (malformed UTF-8 becomes U+FFFD) and never used in streaming mode, so it holds no state between
 * calls: one instance serves every sanitiser.
 */
const TOLERANT_UTF8_DECODER = new TextDecoder();

/** One round of percent-decoding that never throws. */
function decodePercentEscapesTolerantly(text: string): string {
  return text.replace(PERCENT_ESCAPE_RUN, (run) => {
    const bytes = Array.from(run.matchAll(PERCENT_ESCAPE), (match) =>
      Number.parseInt(match[1] ?? '', HEXADECIMAL_RADIX),
    );
    return TOLERANT_UTF8_DECODER.decode(Uint8Array.from(bytes));
  });
}

/** `+` read as a space, then percent escapes decoded twice: the haystack form of a partly decoded echo. */
function normalizeEscapes(text: string): string {
  let normalized = text.replaceAll('+', ' ');
  for (let round = 0; round < PERCENT_DECODING_ROUNDS; round += 1) {
    normalized = decodePercentEscapesTolerantly(normalized);
  }
  return normalized;
}

/** Characters that end a truncated query echo after `path?`: whitespace, quotes, `)` and `>`. */
const QUERY_ECHO_TERMINATORS = '\\s"\'`)>';

/** Everything one request's failures are stripped with, compiled once (on the first failure, in the client). */
interface QueryRedaction {
  /** The secrets and their escape-normalised forms, longest first. */
  readonly secretPattern: RegExp;
  /** `(path)?…` up to a terminator; null when the request path is unknown. */
  readonly pathQueryPattern: RegExp | null;
}

/** Null when there are no secrets (nothing to hide). */
function compileQueryRedaction(
  secrets: readonly string[],
  requestPath: string | null,
): QueryRedaction | null {
  const normalizedSecrets = secrets
    .map(normalizeEscapes)
    .filter((secret) => secret.length >= MIN_QUERY_VALUE_SECRET_LENGTH);
  const secretPattern = compileSecretPattern([...secrets, ...normalizedSecrets]);
  if (secretPattern === null) {
    return null;
  }
  const pathQueryPattern =
    requestPath === null || requestPath === ''
      ? null
      : new RegExp(`(${escapeRegExpLiteral(requestPath)})\\?[^${QUERY_ECHO_TERMINATORS}]*`, 'gi');
  return { secretPattern, pathQueryPattern };
}

/**
 * The prefix rule (fix-pass amendment 4): after the request's path, everything from `?` to the next
 * whitespace, quote, `)` or `>` becomes `[query withheld]`, so a truncated echo (`…?address=200+Exam…`)
 * that matches no whole secret still loses its query. The `?` goes too, as it does when a whole raw search
 * is stripped, so no `path?` is left for a reader (or the geo leak scans) to find.
 */
function withholdQueryAfterPath(text: string, redaction: QueryRedaction): string {
  return redaction.pathQueryPattern === null
    ? text
    : text.replace(redaction.pathQueryPattern, `$1${QUERY_WITHHELD_MARKER}`);
}

/**
 * Strips a transport error's text. The raw text gets the prefix rule and the secrets. Independently, the
 * escape-normalised form of the prefix-ruled text (not of the raw-stripped one, which a short secret such as
 * a ZIP could have split: fix-pass amendment 1) gets the prefix rule again and the secrets, raw and
 * normalised. When the normalised form revealed something, it is what the copy carries; otherwise the
 * raw-stripped text is, so a message without any echo comes back byte for byte.
 */
function stripTransportText(text: string, redaction: QueryRedaction): string {
  const prefixRuled = withholdQueryAfterPath(text, redaction);
  const rawStripped = prefixRuled.replace(redaction.secretPattern, QUERY_WITHHELD_MARKER);
  const normalized = normalizeEscapes(prefixRuled);
  const normalizedStripped = withholdQueryAfterPath(normalized, redaction).replace(
    redaction.secretPattern,
    QUERY_WITHHELD_MARKER,
  );
  return normalizedStripped === normalized ? rawStripped : normalizedStripped;
}

type PropertyRead =
  | { readonly readable: true; readonly value: unknown }
  | { readonly readable: false };

/** Reads `object[key]`; a throwing getter or Proxy trap is reported, never rethrown or inspected. */
function readPropertySafely(object: object, key: PropertyKey): PropertyRead {
  try {
    return { readable: true, value: Reflect.get(object, key) };
  } catch {
    return { readable: false };
  }
}

function readStringProperty(object: object, key: PropertyKey): string | undefined {
  const read = readPropertySafely(object, key);
  return read.readable && typeof read.value === 'string' ? read.value : undefined;
}

/** `instanceof Error`, false when a Proxy's getPrototypeOf trap throws. */
function isErrorSafely(value: unknown): value is Error {
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
}

/** `String(value)`, then the Object.prototype tag (as serializeError does), then a fixed text; never throws. */
function describeNonError(value: unknown): string {
  try {
    return String(value);
  } catch {
    try {
      return Object.prototype.toString.call(value);
    } catch {
      return UNDESCRIBABLE_VALUE;
    }
  }
}

function readMessage(error: Error, redaction: QueryRedaction): string {
  const read = readPropertySafely(error, 'message');
  if (!read.readable) {
    return UNREADABLE_TRANSPORT_ERROR_MESSAGE;
  }
  return typeof read.value === 'string' ? stripTransportText(read.value, redaction) : '';
}

function copyErrorAtDepth(
  error: Error,
  redaction: QueryRedaction,
  depth: number,
  visited: ReadonlySet<object>,
): SanitizedTransportError {
  const name = stripTransportText(
    readStringProperty(error, 'name') ?? FALLBACK_ERROR_NAME,
    redaction,
  );
  const message = readMessage(error, redaction);
  const originalStack = readStringProperty(error, 'stack');
  const originalCode = readStringProperty(error, 'code');
  const causeRead = readPropertySafely(error, 'cause');
  const rawCause = causeRead.readable ? causeRead.value : undefined;
  const nextVisited = new Set([...visited, error]);
  const causeIsRevisit =
    typeof rawCause === 'object' && rawCause !== null && nextVisited.has(rawCause);
  const cause =
    rawCause === undefined || depth >= MAX_SANITIZED_CAUSE_DEPTH || causeIsRevisit
      ? undefined
      : sanitizeAtDepth(rawCause, redaction, depth + 1, nextVisited);
  return new SanitizedTransportError({
    name,
    code: originalCode === undefined ? undefined : stripTransportText(originalCode, redaction),
    message,
    cause,
    // An unreadable message means the stack (which repeats it) is not trusted either.
    stack:
      originalStack === undefined || message === UNREADABLE_TRANSPORT_ERROR_MESSAGE
        ? `${name}: ${message}`
        : stripTransportText(originalStack, redaction),
  });
}

function sanitizeAtDepth(
  thrown: unknown,
  redaction: QueryRedaction,
  depth: number,
  visited: ReadonlySet<object>,
): unknown {
  if (isErrorSafely(thrown)) {
    return copyErrorAtDepth(thrown, redaction, depth, visited);
  }
  if (typeof thrown === 'string') {
    return stripTransportText(thrown, redaction);
  }
  if ((typeof thrown === 'object' && thrown !== null) || typeof thrown === 'function') {
    const message = stripTransportText(describeNonError(thrown), redaction);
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
 * Pure; never mutates `thrown` or any link of its chain, and never throws.
 * Every text (name, string code, message, stack, strings) is stripped of the raw secrets, then, when its
 * escape-normalised form (`+` as space, percent escapes decoded twice, tolerantly) reveals a secret, carried in
 * that normalised form with the secret stripped.
 * - Error → SanitizedTransportError (stripped name, string code, message and stack, sanitised cause, recursively;
 *   a `message` that cannot be read becomes UNREADABLE_TRANSPORT_ERROR_MESSAGE with a frameless stack;
 *   the link at depth MAX_SANITIZED_CAUSE_DEPTH gets no cause, exactly where serializeError stops; a revisited
 *   link ends the chain);
 * - string → stripped string;
 * - other objects → SanitizedTransportError named 'NonError' with the stripped String(value) (Object.prototype
 *   toString fallback, as in serializeError);
 * - undefined, null, number, boolean, bigint, symbol → returned as is (they cannot carry a query).
 * With no secrets, every value comes back by reference (nothing to hide, nothing copied).
 * With `requestPath` (the request URL's pathname), the prefix rule also applies: after that path, everything
 * from `?` (included) to the next whitespace, quote, `)` or `>` becomes `[query withheld]`.
 */
export function sanitizeThrownValue(
  thrown: unknown,
  secrets: readonly string[],
  requestPath: string | null = null,
): unknown {
  const redaction = compileQueryRedaction(secrets, requestPath);
  return redaction === null ? thrown : sanitizeAtDepth(thrown, redaction, 0, new Set());
}

/** The identity sanitiser: hosts that may log their query, and URLs with nothing to hide. */
function keepThrownValue(thrown: unknown): unknown {
  return thrown;
}

/**
 * The per-request sanitiser the client uses: the identity function when `policy.logQueryString` is true or the
 * URL has no query, else `(thrown) => sanitizeThrownValue(thrown, collectQuerySecrets(url), url.pathname)`.
 * Secrets, patterns and the path are compiled once, on the first failure, so a successful request pays only
 * for reading `url.href`.
 */
export function createFailureSanitizer(
  url: URL,
  policy: Pick<HostPolicy, 'logQueryString'>,
): (thrown: unknown) => unknown {
  if (policy.logQueryString || url.search === '') {
    return keepThrownValue;
  }
  // A snapshot, so a caller that mutates its URL after the request cannot change what is withheld.
  const requestHref = url.href;
  // Memo of the one compilation, filled by the first failure; local to this request's closure.
  let compiled: { readonly redaction: QueryRedaction | null } | undefined;
  return (thrown: unknown): unknown => {
    if (compiled === undefined) {
      const requestUrl = new URL(requestHref);
      compiled = {
        redaction: compileQueryRedaction(collectQuerySecrets(requestUrl), requestUrl.pathname),
      };
    }
    const { redaction } = compiled;
    return redaction === null ? thrown : sanitizeAtDepth(thrown, redaction, 0, new Set());
  };
}
