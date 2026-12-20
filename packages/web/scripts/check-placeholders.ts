/**
 * `web-check` step (M2-03 §3.5): fails while any built page contains PLACEHOLDER_MARKER, so the site
 * cannot launch with a fact only Dakota can supply still missing. Scans every HTML page, not only
 * /methodology, so a placeholder typed into the footer or any template is caught too. No override
 * flag on purpose: the only way past it is to fill the fact. Pure core plus a thin command.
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

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** Every built page (iterateBuiltPages) whose HTML contains PLACEHOLDER_MARKER. Pure over the site. */
export function findPlaceholders(site: BuiltSite): readonly PlaceholderFinding[] {
  const findings: PlaceholderFinding[] = [];
  for (const { relativePath, html } of iterateBuiltPages(site)) {
    const count = countOccurrences(html, PLACEHOLDER_MARKER);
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
        `check-placeholders: [${PLACEHOLDER_CHECK}] ${findings.length} page(s) still contain "${PLACEHOLDER_MARKER}"; replace each in methodology-copy.ts and delete its row in methodology-placeholders.ts:`,
      );
      console.error(formatPlaceholderFindings(findings));
      process.exitCode = 1;
      return;
    }
    console.error(`check-placeholders: ${listBuiltPagePaths(site).length} page(s) pass`);
  });
}
