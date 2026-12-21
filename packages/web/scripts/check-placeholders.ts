/**
 * `web-check` step (M2-03 §3.5): fails while any built page contains PLACEHOLDER_MARKER, so the site
 * cannot launch with a fact only Dakota can supply still missing. Dakota's nine facts were filled on
 * 2026-12-21 and the copy renders no marks; the step stays so a placeholder added later still fails. Scans every HTML page, not only
 * /methodology, so a placeholder typed into the footer or any template is caught too. No override
 * flag on purpose: the only way past it is to fill the fact. Pure core plus a thin command.
 *
 * The marker is matched in two views of each page, after decoding character references
 * (`PLACEHOLDER&#58;` counts): the markup as written, which catches attributes, comments and the
 * head, and the markup with every tag removed, which catches a marker split by an element
 * (`PLACE<wbr>HOLDER:`). A page's count is the larger of the two. Text a script assembles at run
 * time is out of reach; static page types carry no script (audit-dist).
 */
import { PLACEHOLDER_MARKER } from '../src/server/methodology/methodology-placeholders.js';
import {
  type BuiltSite,
  iterateBuiltPages,
  listBuiltPagePaths,
  readBuiltSite,
} from './built-site.js';
import { runWebScript } from './run-web-script.js';
import { capReportLines } from './validate-html.js';

export const PLACEHOLDER_CHECK = 'placeholder-in-built-page' as const;

export interface PlaceholderFinding {
  readonly relativePath: string;
  /** Occurrences of PLACEHOLDER_MARKER in the page's HTML. */
  readonly count: number;
  /** The data-placeholder ids found on the page, in order (empty when a marker has no <mark>). */
  readonly ids: readonly string[];
}

/** At most this many report lines are printed; the rest are counted (a template bug could hit every page). */
export const MAX_PLACEHOLDER_REPORT_LINES = 50;

const DATA_PLACEHOLDER_ATTRIBUTE = /\bdata-placeholder="([^"]*)"/g;
const CHARACTER_REFERENCE = /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z]+));/g;
const ANY_TAG = /<[^>]*>/g;
/** Named references that can spell the marker or hide its colon; others are left as written. */
const NAMED_CHARACTERS: Readonly<Record<string, string>> = {
  colon: ':',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** Decodes numeric and the common named character references, once (no double decoding). Pure. */
export function decodeCharacterReferences(html: string): string {
  return html.replace(
    CHARACTER_REFERENCE,
    (whole, decimal: string | undefined, hex: string | undefined, name: string | undefined) => {
      const codePoint =
        decimal !== undefined
          ? Number.parseInt(decimal, 10)
          : hex !== undefined
            ? Number.parseInt(hex, 16)
            : undefined;
      if (codePoint !== undefined) {
        return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : whole;
      }
      return (name !== undefined ? NAMED_CHARACTERS[name] : undefined) ?? whole;
    },
  );
}

/** Marker occurrences in a page: the larger of the decoded markup and the decoded tag-free text. Pure. */
export function countPlaceholderMarkers(html: string): number {
  return Math.max(
    countOccurrences(decodeCharacterReferences(html), PLACEHOLDER_MARKER),
    countOccurrences(decodeCharacterReferences(html.replace(ANY_TAG, '')), PLACEHOLDER_MARKER),
  );
}

/** Every built page (iterateBuiltPages) whose HTML contains PLACEHOLDER_MARKER. Pure over the site. */
export function findPlaceholders(site: BuiltSite): readonly PlaceholderFinding[] {
  const findings: PlaceholderFinding[] = [];
  for (const { relativePath, html } of iterateBuiltPages(site)) {
    const count = countPlaceholderMarkers(html);
    if (count === 0) {
      continue;
    }
    const ids = [...html.matchAll(DATA_PLACEHOLDER_ATTRIBUTE)].map((match) => match[1] ?? '');
    findings.push({ relativePath, count, ids });
  }
  return findings;
}

/** '  methodology/index.html: 10 placeholder(s): correctionsContact, …' per page, capped. */
export function formatPlaceholderFindings(
  findings: readonly PlaceholderFinding[],
  maxLines: number = MAX_PLACEHOLDER_REPORT_LINES,
): string {
  const lines = findings.map(
    ({ relativePath, count, ids }) =>
      `  ${relativePath}: ${count} placeholder(s)${ids.length > 0 ? `: ${ids.join(', ')}` : ''}`,
  );
  return capReportLines(lines.join('\n'), maxLines);
}

const isDirectRun = process.argv[1]?.endsWith('check-placeholders.ts') === true;
if (isDirectRun) {
  runWebScript(async () => {
    const directory = process.argv[2];
    if (directory === undefined) {
      throw new Error('usage: check-placeholders.ts <dist/client directory>');
    }
    const site = await readBuiltSite(directory);
    const findings = findPlaceholders(site);
    if (findings.length > 0) {
      console.error(
        `check-placeholders: [${PLACEHOLDER_CHECK}] ${findings.length} page(s) still contain "${PLACEHOLDER_MARKER}"; replace each with the real text before release:`,
      );
      console.error(formatPlaceholderFindings(findings));
      process.exitCode = 1;
      return;
    }
    console.error(`check-placeholders: ${listBuiltPagePaths(site).length} page(s) pass`);
  });
}
