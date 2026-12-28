/** QA: the checks of `ingest qa`, run in process (M2-26 §4.3). A failing check is content, not an error. */
import type { QaCheck } from '../../qa/qa-report.js';
import type { QaSection } from '../digest-model.js';
import { toDigestText } from '../digest-text.js';

const MAX_DETAIL_LENGTH = 200;

/** Pure. */
export function summarizeQa(checks: readonly QaCheck[]): QaSection {
  return {
    checks: checks.map(({ id, status, observed, expectation }) => ({
      id,
      status,
      detail:
        status === 'pass'
          ? null
          : {
              observed: toDigestText(observed, MAX_DETAIL_LENGTH),
              expectation: toDigestText(expectation, MAX_DETAIL_LENGTH),
            },
    })),
  };
}
