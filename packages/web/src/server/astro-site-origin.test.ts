import { describe, expect, it } from 'vitest';
import { siteOriginOf } from './astro-site-origin.js';

describe('siteOriginOf', () => {
  it('gives the bare origin, without the slash a URL object adds', () => {
    expect(siteOriginOf({ site: new URL('https://just-us.example/') })).toBe(
      'https://just-us.example',
    );
  });

  it('treats an unset site as a programmer error', () => {
    expect(() => siteOriginOf({ site: undefined })).toThrow('impossible: Astro site is not set');
  });
});
