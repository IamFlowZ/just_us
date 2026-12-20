import { describe, expect, it } from 'vitest';
import {
  builtSiteFromText,
  iterateBuiltPages,
  listBuiltPagePaths,
  listBuiltPages,
  toSiteFilePath,
} from './built-site.js';

describe('built-site page listing', () => {
  const site = builtSiteFromText({
    '_astro/site.css': 'a{}',
    'index.html': '<p>home</p>',
    'about/index.html': '<p>about</p>',
  });

  it('lists page paths without the assets', () => {
    expect(listBuiltPagePaths(site)).toEqual(['index.html', 'about/index.html']);
  });

  it('iterates the same pages listBuiltPages returns, reading each only when reached', () => {
    const reads: string[] = [];
    const counting = {
      files: new Map(site.files),
    };
    const originalGet = counting.files.get.bind(counting.files);
    counting.files.get = (path: string) => {
      reads.push(path);
      return originalGet(path);
    };
    const pages = iterateBuiltPages(counting);
    expect(reads).toEqual([]);
    expect(pages.next().value).toEqual({ relativePath: 'index.html', html: '<p>home</p>' });
    expect(reads).toEqual(['index.html']);
    expect([...pages]).toEqual(listBuiltPages(site).slice(1));
  });
});

describe('toSiteFilePath', () => {
  it('maps same-origin paths to files and rejects other origins', () => {
    expect(toSiteFilePath('/_astro/a.css?v=1')).toBe('_astro/a.css');
    expect(toSiteFilePath('/bills/a%20b/#x')).toBe('bills/a b/');
    expect(toSiteFilePath('//cdn.example/a.js')).toBeUndefined();
    expect(toSiteFilePath('https://example.com/')).toBeUndefined();
  });
});
