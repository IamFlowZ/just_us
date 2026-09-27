import { describe, expect, it } from 'vitest';
import { formatSourceKey } from './upsert-by-source-key.js';

describe('formatSourceKey', () => {
  it('renders source:source_id', () => {
    expect(formatSourceKey('congress_gov', 'B001')).toBe('congress_gov:B001');
  });

  it('keeps colons and slashes inside the source id intact', () => {
    expect(formatSourceKey('openstates', 'ocd-bill/1a2b:3')).toBe('openstates:ocd-bill/1a2b:3');
  });

  it('never contains a NUL separator', () => {
    expect(formatSourceKey('senate_gov', '119-2-00123')).not.toContain('\u0000');
  });
});
