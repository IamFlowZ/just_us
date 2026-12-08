import { createOperationalEvent } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import type { MenuLossReason, MenuLossRefusal } from './menu-loss-guard.js';
import { menuRefusalEvent } from './menu-refusal-event.js';

const FALLBACK = new Date('2026-10-02T00:00:00.000Z');

function refusal(reason: MenuLossReason, detail: string): MenuLossRefusal {
  return {
    reason,
    detail: `${detail}; nothing was marked removed`,
    context: { reason, menuEntries: 0, storedLiveVotes: 412, vanishedVotes: 412 },
  };
}

describe('menuRefusalEvent', () => {
  it('an empty menu: a warning with the refusal context, scope and fallback, and no override', () => {
    const event = menuRefusalEvent({
      scope: 'senate:votes:119-2',
      menuKey: 'menu 119-2',
      refusal: refusal(
        'empty-menu',
        'the menu lists no vote, yet the scope has 412 stored live votes',
      ),
      fallbackSince: FALLBACK,
    });
    expect(event).toEqual({
      kind: 'menu-lost-votes',
      severity: 'warning',
      source: 'senate.gov',
      subject: 'menu 119-2',
      summary:
        'Senate menu 119-2 refused (empty-menu): the menu lists no vote, yet the scope has 412 stored live votes; nothing was marked removed, and the run continued incrementally from 2026-10-02T00:00:00.000Z',
      context: {
        reason: 'empty-menu',
        menuEntries: 0,
        storedLiveVotes: 412,
        vanishedVotes: 412,
        scope: 'senate:votes:119-2',
        override: null,
        fallbackSince: '2026-10-02T00:00:00.000Z',
      },
    });
    expect(() => createOperationalEvent(event, 0)).not.toThrow();
  });

  it.each([
    ['stale-menu', '--allow-stale-menu'],
    ['too-many-vanished', '--max-vanished <n>'],
  ] as const)('%s names its one-run override', (reason, override) => {
    const event = menuRefusalEvent({
      scope: 'senate:votes:119-2',
      menuKey: 'menu 119-2',
      refusal: refusal(reason, 'detail'),
      fallbackSince: FALLBACK,
    });
    expect(event.summary).toContain(`refused (${reason})`);
    expect(event.summary).toContain(`accept it for one run with ${override}`);
    expect(event.context).toMatchObject({ reason, override });
    expect(() => createOperationalEvent(event, 0)).not.toThrow();
  });
});
