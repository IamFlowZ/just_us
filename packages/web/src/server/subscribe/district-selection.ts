/**
 * The form's hidden field: the four districts our lookup found, signed, so a script cannot skip the
 * lookup and its rate limit (M4-01 §3.1). It holds district ids, a map year and a time, which are all
 * public, and nothing about the address. It is not tied to a visitor.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { type LegislatorLookup, listRepresentations } from '@just-us/geo';
import type { DistrictSelection } from '@just-us/mail';
import { err, ok, type Result, type Secret } from '@just-us/shared';
import { z } from 'zod';

export type { DistrictSelection };

const MILLISECONDS_PER_SECOND = 1_000;
/** Over the 20 hours after which WCAG 2.2.1 no longer asks for a way to extend a time limit. */
export const DISTRICT_SELECTION_LIFETIME_MS = 24 * 60 * 60 * MILLISECONDS_PER_SECOND;

export type DistrictSelectionProblem = 'malformed' | 'bad-signature' | 'expired';
type FormSecret = Secret<'SUBSCRIBE_FORM_SECRET'>;

const FORMAT_VERSION = 'v1';
const PART_SEPARATOR = '.';
const ID_SEPARATOR = ',';

const districtIdSchema = z.guid();
const selectionSchema = z.object({
  districtIds: z
    .tuple([districtIdSchema, districtIdSchema, districtIdSchema, districtIdSchema])
    .refine((ids) => new Set(ids).size === ids.length, { error: 'the districts repeat' }),
  districtCycle: z.string().regex(/^\d{4}$/),
});
const payloadSchema = z.tuple([
  z.literal(FORMAT_VERSION),
  z
    .string()
    .regex(/^\d{1,12}$/)
    .transform(Number),
  z.string(),
  z.string(),
]);

function signatureOf(payload: string, secret: FormSecret): string {
  return createHmac('sha256', secret.reveal()).update(payload).digest('base64url');
}

/** Pure. In one time whatever the first difference; the lengths are no secret. */
function isSameSignature(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, 'utf8');
  const rightBytes = Buffer.from(right, 'utf8');
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

/** Pure. The lookup's four districts, in seat order. Throws when a lookup does not have exactly four. */
export function toDistrictSelection(legislators: LegislatorLookup): DistrictSelection {
  return selectionSchema.parse({
    districtIds: listRepresentations(legislators).map(({ district }) => district.id),
    districtCycle: legislators.cycle,
  });
}

/** `v1.<expires, epoch seconds>.<cycle>.<id>,<id>,<id>,<id>.<base64url HMAC-SHA-256 of all before it>` */
export function signDistrictSelection(
  selection: DistrictSelection,
  secret: FormSecret,
  now: number,
): string {
  const payload = [
    FORMAT_VERSION,
    String(Math.floor((now + DISTRICT_SELECTION_LIFETIME_MS) / MILLISECONDS_PER_SECOND)),
    selection.districtCycle,
    selection.districtIds.join(ID_SEPARATOR),
  ].join(PART_SEPARATOR);
  return `${payload}${PART_SEPARATOR}${signatureOf(payload, secret)}`;
}

/** The signature is checked before anything is parsed. */
export function verifyDistrictSelection(
  value: string,
  secret: FormSecret,
  now: number,
): Result<DistrictSelection, DistrictSelectionProblem> {
  const signatureStart = value.lastIndexOf(PART_SEPARATOR);
  if (signatureStart < 0) {
    return err('malformed');
  }
  const payload = value.slice(0, signatureStart);
  if (!isSameSignature(value.slice(signatureStart + 1), signatureOf(payload, secret))) {
    return err('bad-signature');
  }
  const parts = payloadSchema.safeParse(payload.split(PART_SEPARATOR));
  if (!parts.success) {
    return err('malformed');
  }
  const [, expiresAtSeconds, districtCycle, districtIds] = parts.data;
  if (expiresAtSeconds * MILLISECONDS_PER_SECOND <= now) {
    return err('expired');
  }
  const selection = selectionSchema.safeParse({
    districtCycle,
    districtIds: districtIds.split(ID_SEPARATOR),
  });
  return selection.success ? ok(selection.data) : err('malformed');
}
