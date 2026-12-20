import { describe, expect, it } from 'vitest';
import { loadStoredJson } from '../../testing/read-model-fixtures.js';
import { WebStoredDataInvalidError } from '../errors.js';
import { parseBillVersionLinks } from './bill-version-links.js';

const recorded = loadStoredJson('bill-version-links.json', 'links');

function recordedLinks(prefix: string): readonly [string, unknown] {
  const found = Object.entries(recorded).find(([key]) => key.startsWith(prefix));
  if (found === undefined) {
    throw new Error(`no recorded links for ${prefix}`);
  }
  return found;
}

describe('parseBillVersionLinks on recorded values', () => {
  it('maps the federal links to { mediaType, url } in stored order', () => {
    const [key, value] = recordedLinks('hconres-107-119 ih');
    const links = parseBillVersionLinks(value, key);
    expect(links.map((link) => link.mediaType)).toEqual([
      'text/html',
      'application/pdf',
      'application/xml',
    ]);
    expect(links[0]?.url).toBe(
      'https://www.congress.gov/119/bills/hconres107/BILLS-119hconres107ih.htm',
    );
  });

  it('maps an Indiana PDF link', () => {
    const [key, value] = recordedLinks('hb-1001-2026');
    expect(parseBillVersionLinks(value, key)).toEqual([
      {
        mediaType: 'application/pdf',
        url: expect.stringMatching(/^https:\/\/iga\.in\.gov\/.+\.pdf$/),
      },
    ]);
  });

  it('keeps an empty array empty (s-2398-119 public law)', () => {
    const [key, value] = recordedLinks('s-2398-119');
    expect(parseBillVersionLinks(value, key)).toEqual([]);
  });

  it('throws WEB_STORED_DATA_INVALID on a link without a url, naming the version', () => {
    expect(() => parseBillVersionLinks([{ media_type: 'text/html' }], 'hr-1-119 ih')).toThrow(
      /bill_versions\.links of hr-1-119 ih/,
    );
    expect(() => parseBillVersionLinks({}, 'hr-1-119 ih')).toThrow(WebStoredDataInvalidError);
  });
});

describe('parseBillVersionLinks refuses non-http URLs (M2-07)', () => {
  it.each(['javascript:alert(1)', 'data:text/html,x', '/relative.pdf', 'ftp://example.gov/a.pdf'])(
    '%j throws WebStoredDataInvalidError',
    (url) => {
      expect(() =>
        parseBillVersionLinks([{ media_type: 'text/html', url }], 'hr-1-119 enr'),
      ).toThrow(WebStoredDataInvalidError);
    },
  );
});
