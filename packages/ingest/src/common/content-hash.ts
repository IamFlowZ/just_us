/**
 * Content hashes for change detection (`votes.content_sha256`). Each source keeps its own algorithm
 * (M1-08 §1.4): the Senate hashes the canonical JSON of the parsed document, the House the response
 * bytes, Indiana a versioned canonical object. A hash is only ever compared with the same row's
 * previous value, so one shared algorithm would buy nothing and changing one would rewrite every
 * stored vote of that source once. This module holds the shared primitives. Pure.
 */
import { sha256Hex } from '@just-us/shared';

const UTF8_ENCODER = new TextEncoder();

function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalize(value: unknown, ancestors: readonly object[]): string {
  if (value === null) {
    return 'null';
  }
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) {
        throw new TypeError(`canonicalJson: ${value} has no JSON form`);
      }
      return JSON.stringify(value);
    case 'object': {
      if (ancestors.includes(value)) {
        throw new TypeError('canonicalJson: the value contains a cycle');
      }
      const path = [...ancestors, value];
      if (Array.isArray(value)) {
        const items: readonly unknown[] = value;
        return `[${items.map((item) => canonicalize(item, path)).join(',')}]`;
      }
      if (!isPlainObject(value)) {
        throw new TypeError(
          `canonicalJson: only plain objects and arrays are JSON-shaped, got ${Object.prototype.toString.call(value)}`,
        );
      }
      const members = Object.entries(value)
        // An undefined property has no JSON form and does not survive jsonb storage, so it is
        // left out exactly as JSON.stringify leaves it out.
        .filter(([, member]) => member !== undefined)
        .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, member]) => `${JSON.stringify(key)}:${canonicalize(member, path)}`);
      return `{${members.join(',')}}`;
    }
    default:
      throw new TypeError(`canonicalJson: a ${typeof value} has no JSON form`);
  }
}

/**
 * JSON with object keys sorted recursively (UTF-16 code unit order) and arrays in order. It is
 * deterministic for any JSON-shaped value, so a hash computed from `raw` read back from jsonb
 * (which reorders keys) equals the one computed at ingest. Object properties whose value is
 * `undefined` are omitted, as JSON.stringify and jsonb omit them.
 *
 * @throws TypeError on anything else: a top-level or array-item `undefined`, functions, symbols,
 * bigints, non-finite numbers, class instances (Date, Map, …) and cycles.
 */
export function canonicalJson(value: unknown): string {
  return canonicalize(value, []);
}

/** Hex sha256 of UTF-8 text. */
export function sha256HexOfText(text: string): string {
  return sha256Hex(UTF8_ENCODER.encode(text));
}

/**
 * votes.content_sha256: the sha256 of the canonical JSON of a parsed source document (what `raw`
 * stores), so formatting-only regeneration upstream does not look like a change and the hash can
 * be recomputed from `raw`.
 */
export function contentSha256(value: unknown): string {
  return sha256HexOfText(canonicalJson(value));
}
