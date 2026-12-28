/**
 * pages/share/[image].png.ts called directly (M2-29). This file lives outside src/pages because Astro
 * routes every .ts file there as an endpoint. The built files are covered by build.integration.test.ts.
 */
import type { APIContext } from 'astro';
import { describe, expect, it } from 'vitest';
import { readPngSize } from '../scripts/check-share-assets.js';
import * as imageEndpoint from './pages/share/[image].png';

/** The endpoint reads only `site` and `params`. */
function context(image: string, site = 'https://just-us.example'): APIContext {
  const partial: Pick<APIContext, 'site' | 'params'> = { site: new URL(site), params: { image } };
  return partial as APIContext;
}

describe('the share image endpoint', () => {
  it('has one static path per page type', () => {
    expect(imageEndpoint.getStaticPaths().map((path) => path.params.image)).toEqual([
      'home-v1',
      'not-found-v1',
      'lookup-v1',
      'legislators-v1',
      'methodology-v1',
      'policy-v1',
      'legislator-v1',
      'bill-v1',
      'vote-v1',
    ]);
  });

  it('answers a PNG card that carries this build’s host', async () => {
    const response = await imageEndpoint.GET(context('bill-v1'));
    expect(response.headers.get('Content-Type')).toBe('image/png');
    const png = new Uint8Array(await response.arrayBuffer());
    expect(readPngSize(png)).toEqual({ width: 1200, height: 630 });
    const otherHost = await imageEndpoint.GET(context('bill-v1', 'https://staging.example'));
    expect(Buffer.compare(png, new Uint8Array(await otherHost.arrayBuffer()))).not.toBe(0);
  });

  it('still answers a card when the host does not fit it', async () => {
    const response = await imageEndpoint.GET(
      context('bill-v1', `https://${'w'.repeat(60)}.example`),
    );
    expect(readPngSize(new Uint8Array(await response.arrayBuffer()))).toEqual({
      width: 1200,
      height: 630,
    });
  });

  it('treats an unknown image as a programmer error', async () => {
    await expect(imageEndpoint.GET(context('nope-v1'))).rejects.toThrow(
      'impossible: unknown share image "nope-v1"',
    );
  });
});
