import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LEGISLATOR_PAGE_LIMITS } from './read-models/legislator-page-limits.js';
import type { SitePages } from './read-models/read-site-pages.js';

const fakeDatabase = { fake: 'database' };
const emptyPages: SitePages = { legislators: [], bills: [], votes: [] };

vi.mock('./build-database.js', () => ({ getBuildDatabase: vi.fn(async () => fakeDatabase) }));
vi.mock('./read-models/read-site-pages.js', () => ({
  readSitePages: vi.fn(async () => emptyPages),
}));
vi.mock('./web-environment.js', () => ({ loadWebEnvironment: () => ({ LOG_LEVEL: 'silent' }) }));

describe('getSitePages', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('reads once per process with the build database and the page limits, sharing one promise', async () => {
    const { getSitePages } = await import('./site-pages.js');
    const { readSitePages } = await import('./read-models/read-site-pages.js');
    const first = getSitePages();
    const second = getSitePages();
    expect(second).toBe(first);
    expect(await first).toBe(emptyPages);
    expect(await getSitePages()).toBe(emptyPages);
    expect(readSitePages).toHaveBeenCalledTimes(1);
    expect(readSitePages).toHaveBeenCalledWith(fakeDatabase, LEGISLATOR_PAGE_LIMITS);
  });

  it('does not retry a failed read: every caller gets the same rejection', async () => {
    const { readSitePages } = await import('./read-models/read-site-pages.js');
    vi.mocked(readSitePages).mockRejectedValueOnce(new Error('database down'));
    const { getSitePages } = await import('./site-pages.js');
    await expect(getSitePages()).rejects.toThrow('database down');
    await expect(getSitePages()).rejects.toThrow('database down');
    expect(readSitePages).toHaveBeenCalledTimes(1);
  });
});
