import { describe, expect, it } from 'vitest';
import { listReconcileFindings, type ReconcileReport } from './reconcile-sends.js';

const CLEAN: ReconcileReport = {
  trackingOn: false,
  suppressions: {
    listed: 9,
    withoutSubscriber: 1,
    applied: 2,
    unchanged: 5,
    lifted: 1,
    notLifted: 0,
  },
  isMessageSearchVerified: true,
  unknownSends: { foundSent: 1, notFound: 0 },
};

describe('listReconcileFindings', () => {
  it('repairs alone are not findings', () => {
    expect(listReconcileFindings(CLEAN)).toEqual([]);
  });

  it('lists everything an operator has to look at', () => {
    expect(
      listReconcileFindings({
        ...CLEAN,
        trackingOn: true,
        suppressions: { ...CLEAN.suppressions, notLifted: 1 },
        unknownSends: { foundSent: 0, notFound: 1 },
      }),
    ).toEqual(['tracking-on', 'suppressions-not-lifted', 'sends-not-found']);
  });
});
