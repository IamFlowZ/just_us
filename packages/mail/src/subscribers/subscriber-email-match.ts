import { subscribers } from '@just-us/db';
import { type SQL, sql } from 'drizzle-orm';
import type { EmailAddress } from '../email-address.js';

/** `lower(email) = lower($1)`, the comparison `subscribers_email_idx` serves. */
export function subscriberEmailIs(email: EmailAddress): SQL {
  return sql`lower(${subscribers.email}) = lower(${email.reveal()})`;
}
