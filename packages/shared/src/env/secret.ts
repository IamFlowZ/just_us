import { inspect } from 'node:util';

/** Brand that marks objects built by {@link createSecret}; module-private so it cannot be forged. */
const SECRET_BRAND: unique symbol = Symbol('just-us.secret');

/**
 * Opaque holder for any sensitive string: API keys and connection strings, and equally
 * resident-supplied input such as an address typed into `just lookup` or the matched address the
 * geocoder echoes back. The value is reachable only through `reveal()`; `JSON.stringify`, template
 * literals, `String()` and `util.inspect` (so pino, console and error contexts too) all yield
 * `[redacted <label>]`, so a Secret that lands in a log line or an error cannot leak its value.
 * Call `reveal()` only at the point of use (a request header, a pg connection, a URL only the HTTP
 * client sees, the one confirmation line shown to the resident).
 */
export interface Secret<Label extends string = string> {
  readonly label: Label;
  readonly reveal: () => string;
  readonly toJSON: () => string;
  readonly toString: () => string;
  readonly [inspect.custom]: () => string;
}

/** Wraps `value` in a frozen {@link Secret} whose printable form is `[redacted <label>]`. */
export function createSecret<Label extends string>(label: Label, value: string): Secret<Label> {
  const placeholder = `[redacted ${label}]`;
  return Object.freeze({
    label,
    reveal: (): string => value,
    toJSON: (): string => placeholder,
    toString: (): string => placeholder,
    [inspect.custom]: (): string => placeholder,
    [SECRET_BRAND]: true,
  });
}

/** True only for objects created by {@link createSecret}. */
export function isSecret(value: unknown): value is Secret {
  return typeof value === 'object' && value !== null && SECRET_BRAND in value;
}
