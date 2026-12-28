/**
 * Everything the dist audit and the weight check need from one built page, read in a single walk
 * of a parse5 tree. parse5 is the HTML parser jsdom itself uses, so the tree (implied elements,
 * entity decoding, <template> contents kept apart, <noscript> parsed as markup because scripting
 * is off) is the one jsdom built; skipping jsdom's window and selector engine is what lets the
 * checks run over thousands of pages in flat memory.
 *
 * Selector semantics mirror what the checks used to ask jsdom (verified against it in
 * page-facts.test.ts): type selectors match any namespace; `[name]` matches only attributes with no
 * namespace (so `xlink:href` is not `[href]`); `rel` and `type` values compare case-insensitively.
 */
import { type DefaultTreeAdapterTypes, html as htmlVocabulary, parse } from 'parse5';

type ParsedNode = DefaultTreeAdapterTypes.Node;
type ParsedElement = DefaultTreeAdapterTypes.Element;

/** The module attributes Astro writes on `<astro-island>`; an empty value means "none". */
export const ISLAND_MODULE_ATTRIBUTES = [
  'component-url',
  'renderer-url',
  'before-hydration-url',
] as const;

export type IslandModuleAttribute = (typeof ISLAND_MODULE_ATTRIBUTES)[number];

export interface InlineHandler {
  /** e.g. 'p'. */
  readonly elementName: string;
  /** As jsdom's getAttributeNames reports it (qualified name), e.g. 'onclick'. */
  readonly attributeName: string;
}

export interface PageFacts {
  /** The root element's `lang`, or null when absent. */
  readonly documentLanguage: string | null;
  /** Every `<script>` element, inline or external, in any namespace. */
  readonly scriptCount: number;
  /** Attributes whose name starts with "on" (any case), in document then attribute order. */
  readonly inlineHandlers: readonly InlineHandler[];
  /** For each element with `href` or `src`, in document order: href, else src. */
  readonly references: readonly string[];
  /** Every element id in the document (template contents excluded). */
  readonly elementIds: ReadonlySet<string>;
  /** The id of each `<main>`, in document order ('' when it has none). */
  readonly mainElementIds: readonly string[];
  readonly headingLevelOneCount: number;
  /**
   * The href of the first focusable element (a[href], enabled button/input/select/textarea,
   * [tabindex] other than "-1"): null when it has no href, undefined when nothing is focusable.
   */
  readonly firstFocusableHref: string | null | undefined;
  /** `link[rel~=stylesheet][href]` hrefs, in document order. */
  readonly stylesheetHrefs: readonly string[];
  /** `script[type=module][src]` srcs, in document order. */
  readonly moduleScriptSources: readonly string[];
  /** Each `<astro-island>`'s non-empty module attributes. */
  readonly islands: readonly Partial<Record<IslandModuleAttribute, string>>[];
  /**
   * Module scripts and island modules, each once, in document order: every module entry point
   * the page loads (the weight check counts these and their static imports).
   */
  readonly moduleUrls: readonly string[];
  /** Every `script[src]` src (module or classic), in document order (M2-09: third-party scripts). */
  readonly scriptSources: readonly string[];
  /** The text of every `script:not([src])`, in document order (M2-09: URLs in inline scripts). */
  readonly inlineScriptTexts: readonly string[];
  /** The text of every `<style>`, in document order (M2-09: cross-origin @import / url()). */
  readonly styleTexts: readonly string[];
  /** Every `[style]` attribute value, in document order. */
  readonly styleAttributes: readonly string[];
  /** Every `link[href]`: its href, its rel tokens (lower-cased) and its `as`, in document order. */
  readonly links: readonly PageLink[];
  /** The text of the first HTML `<title>`, trimmed, or null when there is none (M2-29). */
  readonly documentTitle: string | null;
  /** Every `meta[content]` that has a `name` or a `property`, in document order (M2-29). */
  readonly metaTags: readonly PageMetaTag[];
}

/** One `<meta name|property content>`. A tag with both attributes is reported by its `property`. */
export interface PageMetaTag {
  readonly attribute: 'name' | 'property';
  readonly key: string;
  readonly content: string;
  readonly media: string | null;
}

/** One `<link href>` (M2-09: self-hosted fonts and styles). */
export interface PageLink {
  readonly href: string;
  readonly relations: readonly string[];
  readonly as: string | null;
}

const DISABLEABLE_FORM_CONTROLS: ReadonlySet<string> = new Set(['button', 'select', 'textarea']);
const SELECTOR_WHITESPACE = /[ \t\n\f\r]+/;

function isElement(node: ParsedNode): node is ParsedElement {
  return 'tagName' in node;
}

/** `[name]` in a selector: an attribute of that name with no namespace. */
function plainAttribute(element: ParsedElement, name: string): string | undefined {
  return element.attrs.find(
    (attribute) => attribute.namespace === undefined && attribute.name === name,
  )?.value;
}

/** `element.getAttribute(name)`: the first attribute whose qualified name is `name`. */
function attributeByQualifiedName(element: ParsedElement, name: string): string | undefined {
  return element.attrs.find((attribute) => qualifiedName(attribute) === name)?.value;
}

function qualifiedName(attribute: { readonly name: string; readonly prefix?: string }): string {
  return attribute.prefix === undefined || attribute.prefix === ''
    ? attribute.name
    : `${attribute.prefix}:${attribute.name}`;
}

const equalsIgnoringAsciiCase = (value: string | undefined, expected: string): boolean =>
  value !== undefined && value.toLowerCase() === expected;

function isFocusable(element: ParsedElement): boolean {
  const name = element.tagName;
  if (name === 'a' && plainAttribute(element, 'href') !== undefined) {
    return true;
  }
  const enabled = plainAttribute(element, 'disabled') === undefined;
  if (DISABLEABLE_FORM_CONTROLS.has(name) && enabled) {
    return true;
  }
  if (
    name === 'input' &&
    enabled &&
    !equalsIgnoringAsciiCase(plainAttribute(element, 'type'), 'hidden')
  ) {
    return true;
  }
  const tabIndex = plainAttribute(element, 'tabindex');
  return tabIndex !== undefined && tabIndex !== '-1';
}

/** `textContent`: the concatenated text of every descendant text node. */
function textContentOf(node: ParsedNode): string {
  if ('value' in node && node.nodeName === '#text') {
    return node.value;
  }
  if (!('childNodes' in node)) {
    return '';
  }
  return node.childNodes.map(textContentOf).join('');
}

/** Elements of the document in document order (pre-order), template contents excluded. */
function* elementsInDocumentOrder(root: ParsedNode): Generator<ParsedElement> {
  const pending: ParsedNode[] = [root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (isElement(node)) {
      yield node;
    }
    if ('childNodes' in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
        const child = node.childNodes[index];
        if (child !== undefined) {
          pending.push(child);
        }
      }
    }
  }
}

/** Reads one page's facts. Pure: parses `html` and walks the tree once. */
export function extractPageFacts(html: string): PageFacts {
  // Scripting off, as in jsdom without runScripts: <noscript> content is parsed as markup, so a
  // script or link inside it is seen by the checks (scripting on would make it raw text).
  const document = parse(html, { scriptingEnabled: false });
  let documentLanguage: string | null = null;
  let rootSeen = false;
  let scriptCount = 0;
  let headingLevelOneCount = 0;
  let firstFocusableHref: string | null | undefined;
  let focusableSeen = false;
  const inlineHandlers: InlineHandler[] = [];
  const references: string[] = [];
  const elementIds = new Set<string>();
  const mainElementIds: string[] = [];
  const stylesheetHrefs: string[] = [];
  const moduleScriptSources: string[] = [];
  const islands: Partial<Record<IslandModuleAttribute, string>>[] = [];
  const moduleUrls = new Set<string>();
  const scriptSources: string[] = [];
  const inlineScriptTexts: string[] = [];
  const styleTexts: string[] = [];
  const styleAttributes: string[] = [];
  const links: PageLink[] = [];
  let documentTitle: string | null = null;
  const metaTags: PageMetaTag[] = [];

  for (const element of elementsInDocumentOrder(document)) {
    const name = element.tagName;
    if (!rootSeen) {
      rootSeen = true;
      documentLanguage = attributeByQualifiedName(element, 'lang') ?? null;
    }
    for (const attribute of element.attrs) {
      const attributeName = qualifiedName(attribute);
      if (attributeName.toLowerCase().startsWith('on')) {
        inlineHandlers.push({ elementName: name, attributeName });
      }
    }
    if (
      plainAttribute(element, 'href') !== undefined ||
      plainAttribute(element, 'src') !== undefined
    ) {
      references.push(
        attributeByQualifiedName(element, 'href') ?? attributeByQualifiedName(element, 'src') ?? '',
      );
    }
    const id = attributeByQualifiedName(element, 'id');
    if (id !== undefined) {
      elementIds.add(id);
    }
    if (plainAttribute(element, 'style') !== undefined) {
      styleAttributes.push(attributeByQualifiedName(element, 'style') ?? '');
    }
    if (!focusableSeen && isFocusable(element)) {
      focusableSeen = true;
      firstFocusableHref = attributeByQualifiedName(element, 'href') ?? null;
    }
    if (name === 'script') {
      scriptCount += 1;
      const source = plainAttribute(element, 'src');
      if (source === undefined) {
        inlineScriptTexts.push(textContentOf(element));
      } else {
        scriptSources.push(attributeByQualifiedName(element, 'src') ?? '');
      }
      if (
        source !== undefined &&
        equalsIgnoringAsciiCase(plainAttribute(element, 'type'), 'module')
      ) {
        moduleScriptSources.push(source);
        moduleUrls.add(source);
      }
    } else if (name === 'main') {
      mainElementIds.push(id ?? '');
    } else if (name === 'h1') {
      headingLevelOneCount += 1;
    } else if (name === 'style') {
      styleTexts.push(textContentOf(element));
    } else if (name === 'title') {
      // An inline SVG has <title> elements of its own.
      if (element.namespaceURI === htmlVocabulary.NS.HTML) {
        documentTitle ??= textContentOf(element).trim();
      }
    } else if (name === 'meta') {
      const property = plainAttribute(element, 'property');
      const key = property ?? plainAttribute(element, 'name');
      const content = plainAttribute(element, 'content');
      if (key !== undefined && content !== undefined) {
        metaTags.push({
          attribute: property === undefined ? 'name' : 'property',
          key,
          content,
          media: plainAttribute(element, 'media') ?? null,
        });
      }
    } else if (name === 'link') {
      const href = plainAttribute(element, 'href');
      const relations = plainAttribute(element, 'rel')?.toLowerCase().split(SELECTOR_WHITESPACE);
      if (href !== undefined && relations?.includes('stylesheet') === true) {
        stylesheetHrefs.push(href);
      }
      if (href !== undefined) {
        links.push({
          href: attributeByQualifiedName(element, 'href') ?? '',
          relations: (attributeByQualifiedName(element, 'rel') ?? '')
            .toLowerCase()
            .split(SELECTOR_WHITESPACE)
            .filter((relation) => relation !== ''),
          as: attributeByQualifiedName(element, 'as') ?? null,
        });
      }
    } else if (name === 'astro-island') {
      const island: Partial<Record<IslandModuleAttribute, string>> = {};
      for (const attribute of ISLAND_MODULE_ATTRIBUTES) {
        const url = plainAttribute(element, attribute);
        if (url !== undefined && url !== '') {
          island[attribute] = url;
          moduleUrls.add(url);
        }
      }
      islands.push(island);
    }
  }

  return {
    documentLanguage,
    scriptCount,
    inlineHandlers,
    references,
    elementIds,
    mainElementIds,
    headingLevelOneCount,
    firstFocusableHref,
    stylesheetHrefs,
    moduleScriptSources,
    islands,
    moduleUrls: [...moduleUrls],
    scriptSources,
    inlineScriptTexts,
    styleTexts,
    styleAttributes,
    links,
    documentTitle,
    metaTags,
  };
}
