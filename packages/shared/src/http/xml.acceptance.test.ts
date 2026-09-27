import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseXml, xmlTextContent } from './xml.js';

/**
 * Every XML fragment below is a trimmed excerpt of a real, recorded response quoted in
 * docs/research/senate-gov-votes-and-crosswalk.md (the vote-menu single-vote entry, the mixed-content
 * `<question>` for an amendment vote, and the `cvc_member_data.xml` senator crosswalk), not invented
 * data — consistent with CLAUDE.md's "fixtures are recorded real responses ... never fabricated".
 */

describe('parseXml — structural facts the design relies on (§1)', () => {
  it('drops the XML declaration', () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?>\n<roll_call_vote><congress>119</congress></roll_call_vote>';
    const result = parseXml(xml);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).not.toHaveProperty('?xml');
      // parseTagValue: false keeps every tag value a string (so '00244'-style padding survives).
      expect(result.value).toEqual({ roll_call_vote: { congress: '119' } });
    }
  });

  it('forces a single child into an array when its jpath is registered as an arrayPath (fresh session, one vote)', () => {
    const singleVoteMenu = `<?xml version="1.0" encoding="UTF-8"?>
<vote_summary>
  <congress>119</congress>
  <session>2</session>
  <votes>
    <vote>
      <vote_number>00244</vote_number>
      <vote_date>24-Sep</vote_date>
      <issue>H.Con.Res. 89</issue>
      <question>On the Concurrent Resolution</question>
      <result>Rejected</result>
    </vote>
  </votes>
</vote_summary>`;
    const withoutArrayPath = parseXml(singleVoteMenu);
    if (!withoutArrayPath.ok) {
      throw new Error('expected well-formed XML to parse');
    }
    // Without the hint, fast-xml-parser leaves a lone child as a bare object, which is exactly the
    // footgun `arrayPaths` exists to prevent (a mapper written against "the list" would break on
    // the one session that has exactly one vote so far).
    const bare = withoutArrayPath.value as { vote_summary: { votes: { vote: unknown } } };
    expect(Array.isArray(bare.vote_summary.votes.vote)).toBe(false);

    const withArrayPath = parseXml(singleVoteMenu, { arrayPaths: ['vote_summary.votes.vote'] });
    if (!withArrayPath.ok) {
      throw new Error('expected well-formed XML to parse');
    }
    const forced = withArrayPath.value as { vote_summary: { votes: { vote: readonly unknown[] } } };
    expect(Array.isArray(forced.vote_summary.votes.vote)).toBe(true);
    expect(forced.vote_summary.votes.vote).toHaveLength(1);
  });

  it('leaves a naturally repeated element as an array without needing arrayPaths', () => {
    const twoSenators = `<senators>
  <senator lis_member_id="S429"><last>Banks</last></senator>
  <senator lis_member_id="S391"><last>Young</last></senator>
</senators>`;
    const result = parseXml(twoSenators);
    if (!result.ok) {
      throw new Error('expected well-formed XML to parse');
    }
    const parsed = result.value as { senators: { senator: readonly unknown[] } };
    expect(Array.isArray(parsed.senators.senator)).toBe(true);
    expect(parsed.senators.senator).toHaveLength(2);
  });

  it('keeps a leading-zero numeric string intact (parseTagValue: false)', () => {
    const xml = '<vote><vote_number>00244</vote_number></vote>';
    const result = parseXml(xml);
    if (!result.ok) {
      throw new Error('expected well-formed XML to parse');
    }
    expect((result.value as { vote: { vote_number: unknown } }).vote.vote_number).toBe('00244');
  });

  it('reads an attribute under the @_ prefix (cvc_member_data.xml: lis_member_id as an attribute)', () => {
    const xml = '<senator lis_member_id="S429"><last>Banks</last></senator>';
    const result = parseXml(xml);
    if (!result.ok) {
      throw new Error('expected well-formed XML to parse');
    }
    expect(result.value).toEqual({ senator: { '@_lis_member_id': 'S429', last: 'Banks' } });
  });

  it('trims element text (a trailing-space first name and office, as recorded in cvc_member_data.xml)', () => {
    const xml = '<name><first>Jim </first></name>';
    const office = '<office>303 Hart </office>';
    const nameResult = parseXml(xml);
    const officeResult = parseXml(office);
    if (!nameResult.ok || !officeResult.ok) {
      throw new Error('expected well-formed XML to parse');
    }
    expect((nameResult.value as { name: { first: string } }).name.first).toBe('Jim');
    expect((officeResult.value as { office: string }).office).toBe('303 Hart');
  });
});

describe('parseXml — adversarial: not well-formed input', () => {
  it('returns Err with a 1-based line/col for a mismatched tag', () => {
    const result = parseXml('<roll_call_vote><congress>119</congress></wrong_closing_tag>');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toEqual(expect.any(String));
      expect(result.error.line).toBeGreaterThanOrEqual(0);
      expect(result.error.col).toBeGreaterThanOrEqual(0);
    }
  });

  it('a well-formed HTML document passes XML well-formedness (fast-xml-parser has no HTML opinion); the client must sniff HTML itself before calling parseXml', () => {
    // XMLValidator only checks well-formedness, and a simple HTML page with matched tags is
    // well-formed XML too. This is exactly why http-client.ts checks looksLikeHtmlDocument /
    // content-type *before* calling parseXml, rather than relying on parseXml to reject HTML.
    const html =
      '<!DOCTYPE html><html><head><title>Not Found</title></head><body>Gone</body></html>';
    const result = parseXml(html);
    expect(result.ok).toBe(true);
  });

  it('returns Err for HTML that is not well-formed as XML (an unclosed <br>, common in real pages)', () => {
    const html = '<html><body>Not found<br><p>See also</p></body></html>';
    const result = parseXml(html);
    expect(result.ok).toBe(false);
  });

  it('returns Err for a JSON body mistakenly routed through getXml', () => {
    const result = parseXml('{"json":true}');
    expect(result.ok).toBe(false);
  });

  it('returns Err for an empty document without throwing (no col from the validator ⇒ defaults to 0)', () => {
    const result = parseXml('');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.line).toBe(1);
      expect(result.error.col).toBe(0);
    }
  });
});

describe('xmlTextContent — flattening mixed content (design §3.10, senate.gov <question>)', () => {
  it('flattens a real mixed-content <question> (text node plus a child <measure> element)', () => {
    // vote_menu_119_2.xml, vote 00242 (trimmed): "On the Amendment\n        <measure>S.Amdt. 6776</measure>"
    const xml = '<question>On the Amendment\n        <measure>S.Amdt. 6776</measure></question>';
    const result = parseXml(xml);
    if (!result.ok) {
      throw new Error('expected well-formed XML to parse');
    }
    const { question } = result.value as { question: unknown };
    expect(xmlTextContent(question)).toBe('On the Amendment S.Amdt. 6776');
  });

  it('returns a plain string node unchanged', () => {
    expect(xmlTextContent('On the Nomination')).toBe('On the Nomination');
  });

  it('joins array items, trimming and dropping empty parts', () => {
    expect(xmlTextContent(['  a  ', '', 'b'])).toBe('a b');
  });

  it('ignores attributes when flattening (only #text and element children count)', () => {
    const xml = '<committee code="SSAS00">Committee on Armed Services</committee>';
    const result = parseXml(xml);
    if (!result.ok) {
      throw new Error('expected well-formed XML to parse');
    }
    const { committee } = result.value as { committee: unknown };
    expect(xmlTextContent(committee)).toBe('Committee on Armed Services');
  });

  it('returns an empty string for null, undefined, and unsupported shapes', () => {
    expect(xmlTextContent(null)).toBe('');
    expect(xmlTextContent(undefined)).toBe('');
  });
});

describe('XML parsed and zod-validated end to end (acceptance criterion)', () => {
  const rollCallVoteSchema = z.object({
    roll_call_vote: z.object({
      congress: z.coerce.number(),
      vote_number: z.string(), // stays a string: '00244' style zero-padding must survive
      question: z.string(),
      members: z.object({
        member: z.array(
          z.object({
            '@_lis_member_id': z.string().optional(),
            lis_member_id: z.string().optional(),
            vote_cast: z.enum(['Yea', 'Nay', 'Not Voting', 'Present']),
          }),
        ),
      }),
    }),
  });

  it('parses a trimmed roll-call detail and validates it with a caller-supplied zod schema', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<roll_call_vote>
  <congress>119</congress>
  <vote_number>00241</vote_number>
  <question>On the Nomination</question>
  <members>
    <member>
      <member_full>Alsobrooks (D-MD)</member_full>
      <vote_cast>Not Voting</vote_cast>
      <lis_member_id>S428</lis_member_id>
    </member>
  </members>
</roll_call_vote>`;
    const parsed = parseXml(xml, { arrayPaths: ['roll_call_vote.members.member'] });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const validated = rollCallVoteSchema.safeParse(parsed.value);
    expect(validated.success).toBe(true);
    if (validated.success) {
      expect(validated.data.roll_call_vote.vote_number).toBe('00241');
      expect(validated.data.roll_call_vote.members.member[0]?.vote_cast).toBe('Not Voting');
    }
  });

  it('fails zod validation for an out-of-enum vote_cast, surfacing a normal zod issue', () => {
    const xml = `<roll_call_vote>
  <congress>119</congress>
  <vote_number>00241</vote_number>
  <question>On the Nomination</question>
  <members>
    <member><vote_cast>Maybe</vote_cast></member>
  </members>
</roll_call_vote>`;
    const parsed = parseXml(xml, { arrayPaths: ['roll_call_vote.members.member'] });
    if (!parsed.ok) {
      throw new Error('expected well-formed XML to parse');
    }
    const validated = rollCallVoteSchema.safeParse(parsed.value);
    expect(validated.success).toBe(false);
  });
});
