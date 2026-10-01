import { describe, expect, it } from 'vitest';
import { countIssuesByKind, MAPPING_ISSUE_KINDS } from './mapping-issues.js';

describe('countIssuesByKind', () => {
  it('has every kind, zero when absent', () => {
    const counts = countIssuesByKind([]);
    expect(Object.keys(counts).sort()).toEqual([...MAPPING_ISSUE_KINDS].sort());
    expect(Object.values(counts).every((count) => count === 0)).toBe(true);
  });

  it('tallies issues by kind', () => {
    const counts = countIssuesByKind([
      { kind: 'unresolved-voter', detail: 'in:2026:senate:rc:8: Zay (unknown-person-id)' },
      {
        kind: 'unresolved-voter',
        detail: 'in:2026:house:rc:344: Mr. Speaker (presiding-officer-undetermined)',
      },
      { kind: 'motion-kind-other', detail: 'Committee' },
    ]);
    expect(counts['unresolved-voter']).toBe(2);
    expect(counts['motion-kind-other']).toBe(1);
    expect(counts['vote-key-fallback']).toBe(0);
  });
});
