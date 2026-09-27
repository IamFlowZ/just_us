import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { err, ok, type Result } from '../result.js';

/** Key fast-xml-parser uses for an element's own text when it also has children or attributes. */
export const XML_TEXT_NODE_NAME = '#text' as const;

/** Prefix of attribute keys (`lis_member_id="S391"` → `@_lis_member_id`). */
export const XML_ATTRIBUTE_PREFIX = '@_' as const;

/** Per-document parse options. */
export interface XmlParseOptions {
  /**
   * Dotted paths (from the root element, declaration excluded) that must always parse as arrays,
   * even with one child, e.g. ['vote_summary.votes.vote', 'roll_call_vote.members.member'].
   */
  readonly arrayPaths?: readonly string[] | undefined;
}

/** Why a body is not well-formed XML. `line`/`col` are 1-based; 0 when the validator gives none. */
export interface XmlSyntaxError {
  readonly message: string;
  readonly line: number;
  readonly col: number;
}

function toJPathString(jPathOrMatcher: string | { toString: () => string }): string {
  return typeof jPathOrMatcher === 'string' ? jPathOrMatcher : jPathOrMatcher.toString();
}

/**
 * XMLValidator.validate, then XMLParser with: ignoreDeclaration, attributes kept under '@_',
 * text under '#text', no tag or attribute value parsing (everything stays a string, so '00001'
 * survives; zod coerces), trimmed values, and `arrayPaths` forced to arrays.
 */
export function parseXml(
  text: string,
  options: XmlParseOptions = {},
): Result<unknown, XmlSyntaxError> {
  const validation = XMLValidator.validate(text);
  if (validation !== true) {
    const { msg, line, col } = validation.err;
    return err(
      Object.freeze({
        message: msg,
        line: typeof line === 'number' ? line : 0,
        // The validator omits `col` for some errors (e.g. an empty document).
        col: typeof col === 'number' ? col : 0,
      }),
    );
  }
  const arrayPaths: ReadonlySet<string> = new Set(options.arrayPaths ?? []);
  const parser = new XMLParser({
    ignoreDeclaration: true,
    ignoreAttributes: false,
    attributeNamePrefix: XML_ATTRIBUTE_PREFIX,
    textNodeName: XML_TEXT_NODE_NAME,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
    isArray: (_tagName, jPathOrMatcher) => arrayPaths.has(toJPathString(jPathOrMatcher)),
  });
  try {
    const parsed: unknown = parser.parse(text);
    return ok(parsed);
  } catch (error) {
    // Well-formed but unparseable (e.g. entity expansion over fast-xml-parser's limits): still not usable XML.
    if (error instanceof Error) {
      return err(Object.freeze({ message: error.message, line: 0, col: 0 }));
    }
    throw error;
  }
}

function joinTextParts(parts: readonly string[]): string {
  return parts
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .join(' ');
}

/**
 * Flattens mixed content to text: string → itself; `{ '#text', …children }` → own text then each
 * child's text, space-joined (attributes skipped); arrays → each item's text; anything else → ''.
 * For senate.gov `<question>On the Nomination <b>PN999-1</b></question>`.
 */
export function xmlTextContent(node: unknown): string {
  if (typeof node === 'string') {
    return node;
  }
  if (typeof node === 'number' || typeof node === 'boolean' || typeof node === 'bigint') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return joinTextParts(node.map(xmlTextContent));
  }
  if (typeof node !== 'object' || node === null) {
    return '';
  }
  const entries = Object.entries(node);
  const ownText = entries
    .filter(([key]) => key === XML_TEXT_NODE_NAME)
    .map(([, value]) => xmlTextContent(value));
  const childTexts = entries
    .filter(([key]) => key !== XML_TEXT_NODE_NAME && !key.startsWith(XML_ATTRIBUTE_PREFIX))
    .map(([, value]) => xmlTextContent(value));
  return joinTextParts([...ownText, ...childTexts]);
}
