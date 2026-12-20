/**
 * Which built pages the browser checks visit (M2-06 §3.8, shared with M2-08): per page type, the
 * first page in path order and the page with the most HTML bytes (the longest lists and tables,
 * where reflow and target size are most likely to fail), de-duplicated. Pure.
 */
import {
  classifyBuiltPageAgainst,
  type PageTypeDefinition,
  type PageTypeName,
} from '../src/server/page-types.js';
import { type BuiltSite, listBuiltPagePaths } from './built-site.js';

export interface BrowserCheckPage<Name extends string = PageTypeName> {
  readonly pageType: Name;
  readonly relativePath: string;
  readonly reason: 'first' | 'largest' | 'first-and-largest';
}

interface SizedPage {
  readonly relativePath: string;
  readonly bytes: number;
}

/**
 * Per classified page type, in the table's declaration order: the first page in path order and
 * the largest (ties go to the earlier path), as one entry when they are the same page. Types with
 * no built page are skipped; unclassified pages are the audit's business.
 */
export function selectBrowserCheckPages<Name extends string>(
  site: BuiltSite,
  pageTypes: Readonly<Record<Name, PageTypeDefinition>>,
): readonly BrowserCheckPage<Name>[] {
  const pagesByType = new Map<Name, SizedPage[]>();
  // Paths only: each page's bytes are read once for its size and not kept (M2-16 heap rule).
  const inPathOrder = listBuiltPagePaths(site).toSorted((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  for (const relativePath of inPathOrder) {
    const classified = classifyBuiltPageAgainst(relativePath, pageTypes);
    if (classified.kind !== 'classified') {
      continue;
    }
    const bytes = site.files.get(relativePath)?.byteLength ?? 0;
    pagesByType.set(classified.pageType, [
      ...(pagesByType.get(classified.pageType) ?? []),
      { relativePath, bytes },
    ]);
  }
  return (Object.keys(pageTypes) as Name[]).flatMap((pageType): BrowserCheckPage<Name>[] => {
    const pages = pagesByType.get(pageType) ?? [];
    const [first] = pages;
    if (first === undefined) {
      return [];
    }
    const largest = pages.reduce((best, candidate) =>
      candidate.bytes > best.bytes ? candidate : best,
    );
    if (largest.relativePath === first.relativePath) {
      return [{ pageType, relativePath: first.relativePath, reason: 'first-and-largest' }];
    }
    return [
      { pageType, relativePath: first.relativePath, reason: 'first' },
      { pageType, relativePath: largest.relativePath, reason: 'largest' },
    ];
  });
}
