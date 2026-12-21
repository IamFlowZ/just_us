import { createLogger } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import {
  checkOptionalUrl,
  firstAcceptedUrl,
  logRejectedUrls,
  REJECTED_URL_LOG_MESSAGE,
  toRejectedUrl,
} from './rejected-url.js';

describe('logRejectedUrls (M2-18 U2)', () => {
  it('writes one warn line per rejection with key, field, reason, scheme and host only', () => {
    const lines: string[] = [];
    const logger = createLogger({
      level: 'info',
      destination: { write: (line) => lines.push(line) },
    });
    const rejected = checkOptionalUrl(
      'vote.source_url',
      'ftp://files.example.org/private/path?token=secret#frag',
    ).rejected;
    logRejectedUrls(logger, '119-2-100', rejected);
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    /** pino's own fields; everything else is the payload this module wrote. */
    const PINO_FIELDS = new Set(['level', 'time', 'pid', 'hostname', 'msg']);
    const payload = Object.fromEntries(
      Object.entries(parsed).filter(([key]) => !PINO_FIELDS.has(key)),
    );
    expect({ level: parsed['level'], msg: parsed['msg'] }).toEqual({
      level: 40,
      msg: REJECTED_URL_LOG_MESSAGE,
    });
    expect(payload).toEqual({
      key: '119-2-100',
      field: 'vote.source_url',
      reason: 'scheme',
      scheme: 'ftp',
      host: 'files.example.org',
    });
    expect(lines[0]).not.toMatch(/private|secret|frag/);
  });

  it('writes nothing for no rejections', () => {
    const lines: string[] = [];
    const logger = createLogger({ destination: { write: (line) => lines.push(line) } });
    logRejectedUrls(logger, 'k', []);
    expect(lines).toEqual([]);
  });
});

describe('checkOptionalUrl and firstAcceptedUrl', () => {
  it('absent values are not rejections', () => {
    expect(checkOptionalUrl('legislator.image_url', '')).toEqual({ url: null, rejected: [] });
    expect(checkOptionalUrl('legislator.image_url', null)).toEqual({ url: null, rejected: [] });
  });

  it('a refused value becomes null with its field', () => {
    expect(checkOptionalUrl('legislator.image_url', 'data:image/png;base64,AA')).toEqual({
      url: null,
      rejected: [
        toRejectedUrl('legislator.image_url', { reason: 'scheme', scheme: 'data', host: null }),
      ],
    });
  });

  it('takes the first acceptable candidate and reports only the refused ones before it', () => {
    expect(
      firstAcceptedUrl('bill.source_url', [
        undefined,
        'javascript:alert(1)',
        ' https://iga.in.gov/a ',
        'mailto:x@y.z',
      ]),
    ).toEqual({
      url: 'https://iga.in.gov/a',
      rejected: [{ field: 'bill.source_url', reason: 'scheme', scheme: 'javascript', host: null }],
    });
  });

  it('no acceptable candidate → null with every refusal', () => {
    expect(
      firstAcceptedUrl('vote.source_url', ['javascript:a', '/relative']).rejected,
    ).toHaveLength(2);
    expect(firstAcceptedUrl('vote.source_url', []).url).toBeNull();
  });
});
