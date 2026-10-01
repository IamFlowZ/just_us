import { isJustUsError } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { NoTrackedMembersError, SourceDataError, SourceUnavailableError } from './ingest-errors.js';

describe('Senate ingest errors', () => {
  it('SourceDataError names source, entity, key and invariant', () => {
    const error = new SourceDataError({
      source: 'senate.gov',
      entity: 'senate-vote',
      key: '119-2-00244',
      invariant: 'tally-mismatch',
      detail: 'yes 48 ≠ yeas 49',
      context: { extra: 1 },
    });
    expect(error.message).toBe(
      'senate.gov senate-vote 119-2-00244: tally-mismatch: yes 48 ≠ yeas 49',
    );
    expect(error.code).toBe('INGEST_SOURCE_DATA');
    expect(error.context).toMatchObject({ invariant: 'tally-mismatch', extra: 1 });
    expect(isJustUsError(error)).toBe(true);
  });

  it('NoTrackedMembersError tells the operator what to run', () => {
    const error = new NoTrackedMembersError(121);
    expect(error.code).toBe('INGEST_NO_TRACKED_MEMBERS');
    expect(error.message).toContain('121st Congress');
    expect(error.message).toContain('--only members');
  });

  it('SourceUnavailableError keeps the last transport failure as its cause', () => {
    const cause = new Error('last');
    const error = new SourceUnavailableError({
      consecutiveFailures: 5,
      lastItemKey: '119-2-00050',
      cause,
    });
    expect(error.code).toBe('INGEST_SOURCE_UNAVAILABLE');
    expect(error.cause).toBe(cause);
    expect(error.message).toContain('119-2-00050');
  });
});
