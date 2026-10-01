import { z } from 'zod';
import { LIS_MEMBER_ID_PATTERN, STATE_CODE_PATTERN } from './roll-call-vote-schema.js';
import { BIOGUIDE_ID_PATTERN } from './support/identifier-patterns.js';

const cvcSenatorSchema = z.looseObject({
  /** An attribute: <senator lis_member_id="S391">. */
  '@_lis_member_id': z.string().regex(LIS_MEMBER_ID_PATTERN),
  /** Trailing spaces are already trimmed by the parser ('Jim ' → 'Jim'). */
  name: z.looseObject({ first: z.string(), last: z.string() }),
  party: z.string(),
  state: z.string().regex(STATE_CODE_PATTERN),
  bioguideId: z.string().regex(BIOGUIDE_ID_PATTERN),
});

/** `LIS_MEMBER/cvc_member_data.xml`: senate.gov's own LIS ↔ bioguide pairing, regenerated daily. */
export const cvcMemberDataDocumentSchema = z.looseObject({
  senators: z.looseObject({ senator: z.array(cvcSenatorSchema).min(1) }),
});
/** The validated member file. */
export type CvcMemberDataDocument = z.output<typeof cvcMemberDataDocumentSchema>;

/** Elements that must parse as arrays even with one child. */
export const CVC_MEMBER_DATA_ARRAY_PATHS = ['senators.senator'] as const;
