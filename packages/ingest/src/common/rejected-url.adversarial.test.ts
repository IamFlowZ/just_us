/** M2-18 tester round: a rejection log line never carries the URL (path, query, credentials) anywhere. */
import { createLogger } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { checkOptionalUrl, logRejectedUrls } from './rejected-url.js';

describe('logRejectedUrls leaks nothing', () => {
  it.each([
    'ftp://user:SECRETPW@example.org/private/path?token=SECRETPW#SECRETPW',
    'javascript:alert("SECRETPW")',
    'http://10.0.0.5/SECRETPW?x=1',
    'https://a.orghttps://b.org/SECRETPW',
    'data:text/plain;base64,SECRETPW',
  ])('%s', (url) => {
    const lines: string[] = [];
    const logger = createLogger({
      level: 'trace',
      destination: { write: (line) => lines.push(line) },
    });
    const checked = checkOptionalUrl('legislator.image_url', url);
    expect(checked.rejected).toHaveLength(1);
    logRejectedUrls(logger, 'person:abc', checked.rejected);
    const output = lines.join('');
    expect(output.length).toBeGreaterThan(0);
    expect(output).not.toContain('SECRETPW');
    expect(output).not.toContain('private/path');
    expect(output).not.toContain(url);
  });
});
