/**
 * Deletes one person on their request (M4-01 §4.5). Districts, tokens and sends go with the row (`on
 * delete cascade`). Postmark's own suppressions stay, so an address that reported spam is still refused.
 */
import { type Database, subscribers } from '@just-us/db';
import type { EmailAddress } from '../email-address.js';
import { subscriberEmailIs } from './subscriber-email-match.js';
import { withSubscriberStoreErrors } from './subscriber-store-error.js';

export function deleteSubscriber(
  db: Database,
  email: EmailAddress,
): Promise<'deleted' | 'not-found'> {
  return withSubscriberStoreErrors('delete subscriber', async () => {
    const deleted = await db
      .delete(subscribers)
      .where(subscriberEmailIs(email))
      .returning({ id: subscribers.id });
    return deleted.length === 0 ? 'not-found' : 'deleted';
  });
}
