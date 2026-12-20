import { describe, expect, it } from 'vitest';
import { renderRobotsTxt } from './robots-txt.js';

describe('renderRobotsTxt', () => {
  it('disallows only the lookup result route and names the sitemap index on the origin', () => {
    expect(renderRobotsTxt('https://staging.example.org')).toBe(
      'User-agent: *\nDisallow: /lookup/results\n\nSitemap: https://staging.example.org/sitemap.xml\n',
    );
  });

  it('never disallows the whole site (staging relies on its noindex header being fetched)', () => {
    expect(renderRobotsTxt('https://example.invalid')).not.toMatch(/^Disallow: \/$/m);
  });
});
