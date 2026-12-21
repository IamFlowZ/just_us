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
  readonly reason: 'first' | 'largest' | 'first-and-largest' | 'every';
}

/**
 * Page types small and few enough that the browser checks visit every page, not a sample: the two
 * policy documents (M2-03 fill), so the trademark policy is checked as well as the larger CLA.
 */
export const BROWSER_CHECK_EVERY_PAGE_TYPES: ReadonlySet<PageTypeName> = new Set([
  'policyDocument',
]);

interface SizedPage {
  readonly relativePath: string;
  readonly bytes: number;
}

/** The first and the largest page of one type seen so far. */
interface FirstAndLargest {
  readonly first: SizedPage;
  readonly largest: SizedPage;
}

/**
 * Per classified page type, in the table's declaration order: the first page in path order and
 * the largest (ties go to the earlier path), as one entry when they are the same page; every page,
 * in path order, of a type named in `everyPageTypes`. Types with
 * no built page are skipped; unclassified pages are the audit's business. One pass, constant work
 * per page.
 */
export function selectBrowserCheckPages<Name extends string>(
  site: BuiltSite,
  pageTypes: Readonly<Record<Name, PageTypeDefinition>>,
  everyPageTypes: ReadonlySet<string> = new Set(),
): readonly BrowserCheckPage<Name>[] {
  // Paths only: each page's bytes are read once for its size and not kept (M2-16 heap rule).
  const inPathOrder = listBuiltPagePaths(site).toSorted((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  const picks = new Map<Name, FirstAndLargest>();
  const everyPage = new Map<Name, string[]>();
  for (const relativePath of inPathOrder) {
    const classified = classifyBuiltPageAgainst(relativePath, pageTypes);
    if (classified.kind !== 'classified') {
      continue;
    }
    if (everyPageTypes.has(classified.pageType)) {
      everyPage.set(classified.pageType, [
        ...(everyPage.get(classified.pageType) ?? []),
        relativePath,
      ]);
      continue;
    }
    const page: SizedPage = { relativePath, bytes: site.files.get(relativePath)?.byteLength ?? 0 };
    const seen = picks.get(classified.pageType);
    picks.set(
      classified.pageType,
      seen === undefined
        ? { first: page, largest: page }
        : { first: seen.first, largest: page.bytes > seen.largest.bytes ? page : seen.largest },
    );
  }
  return (Object.keys(pageTypes) as Name[]).flatMap((pageType): BrowserCheckPage<Name>[] => {
    const every = everyPage.get(pageType);
    if (every !== undefined) {
      return every.map((relativePath) => ({ pageType, relativePath, reason: 'every' }));
    }
    const pick = picks.get(pageType);
    if (pick === undefined) {
      return [];
    }
    if (pick.largest.relativePath === pick.first.relativePath) {
      return [{ pageType, relativePath: pick.first.relativePath, reason: 'first-and-largest' }];
    }
    return [
      { pageType, relativePath: pick.first.relativePath, reason: 'first' },
      { pageType, relativePath: pick.largest.relativePath, reason: 'largest' },
    ];
  });
}
