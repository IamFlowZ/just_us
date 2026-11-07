/**
 * The operational event of a Senate menu the loss guard refused (M1-12 AC8, M1-08 P5). The refusal
 * is a typed result, not a throw, so the session builds the event itself. Pure.
 */
import type { OperationalEventInput } from '@just-us/shared';
import {
  ALERTING_SOURCE_INVARIANT_SEVERITIES,
  INGEST_OPERATIONAL_EVENT_KINDS,
} from '../../common/operational-events.js';
import { MENU_LOSS_OVERRIDES, type MenuLossRefusal } from './menu-loss-guard.js';

/** The `source` of every Senate event: the system whose data broke the invariant. */
const SENATE_SOURCE = 'senate.gov';

/**
 * The 'menu-lost-votes' event (warning) for a menu the guard refused: context = the refusal's log
 * context plus scope, the one-run override (if any) and fallbackSince.
 */
export function menuRefusalEvent(input: {
  readonly scope: string;
  /** voteMenuKey(congress, session): 'menu 119-2'. */
  readonly menuKey: string;
  readonly refusal: MenuLossRefusal;
  readonly fallbackSince: Date;
}): OperationalEventInput {
  const { refusal } = input;
  const kind = INGEST_OPERATIONAL_EVENT_KINDS.menuLostVotes;
  const override = MENU_LOSS_OVERRIDES[refusal.reason];
  const fallbackSince = input.fallbackSince.toISOString();
  const remedy =
    override === null ? '' : `; if the menu is right, accept it for one run with ${override}`;
  return {
    kind,
    severity: ALERTING_SOURCE_INVARIANT_SEVERITIES[kind],
    source: SENATE_SOURCE,
    subject: input.menuKey,
    summary: `Senate ${input.menuKey} refused (${refusal.reason}): ${refusal.detail}, and the run continued incrementally from ${fallbackSince}${remedy}`,
    context: { ...refusal.context, scope: input.scope, override, fallbackSince },
  };
}
