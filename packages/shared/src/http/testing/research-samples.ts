/**
 * Test inputs trimmed from the live responses quoted in docs/research/*.md (verified 2026-09-26).
 * The research docs' inline `<!-- … -->` annotations and `...` elisions are removed; nothing else is
 * invented. Not exported from the package index.
 */

/** senate-gov-votes-and-crosswalk.md: `vote_menu_119_2.xml`, votes 00244 and 00242. */
export const SENATE_VOTE_MENU_119_2_XML = `<?xml version="1.0" encoding="UTF-8"?>
<vote_summary>
  <congress>119</congress>
  <session>2</session>
  <congress_year>2026</congress_year>
  <votes>
    <vote>
      <vote_number>00244</vote_number>
      <vote_date>24-Sep</vote_date>
      <issue>H.Con.Res. 89</issue>
      <question>On the Concurrent Resolution
         </question>
      <result>Rejected</result>
      <vote_tally>
        <yeas>49</yeas>
        <nays>50</nays>
      </vote_tally>
    </vote>
    <vote>
      <vote_number>00242</vote_number>
      <vote_date>24-Sep</vote_date>
      <issue>S. 4668</issue>
      <question>On the Amendment
        <measure>S.Amdt. 6776</measure></question>
      <result>Agreed to</result>
    </vote>
  </votes>
</vote_summary>
`;

/** The same menu reduced to the single en bloc vote 00225 (one vote, one matter). */
export const SENATE_VOTE_MENU_EN_BLOC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<vote_summary>
  <congress>119</congress>
  <session>2</session>
  <congress_year>2026</congress_year>
  <votes>
    <vote>
      <vote_number>00225</vote_number>
      <vote_date>07-Aug</vote_date>
      <en_bloc>
        <matter>
          <issue>PN961-1</issue>
          <question>On the Nomination</question>
          <result>Confirmed</result>
        </matter>
      </en_bloc>
      <vote_tally><yeas>51</yeas><nays>47</nays></vote_tally>
      <title>Confirmation: En Bloc nominations provided for under the provisions of S. Res. 817</title>
    </vote>
  </votes>
</vote_summary>
`;

/** senate-gov-votes-and-crosswalk.md: `vote_119_2_00241.xml` (nomination), one member kept. */
export const SENATE_VOTE_119_2_00241_XML = `<?xml version="1.0" encoding="UTF-8"?>
<roll_call_vote>
  <congress>119</congress>
  <session>2</session>
  <congress_year>2026</congress_year>
  <vote_number>241</vote_number>
  <vote_date>September 23, 2026,  02:16 PM</vote_date>
  <modify_date>September 23, 2026,  03:46 PM</modify_date>
  <vote_question_text>On the Nomination PN999-1</vote_question_text>
  <vote_result_text>Nomination Confirmed (50-47)</vote_result_text>
  <question>On the Nomination</question>
  <majority_requirement>1/2</majority_requirement>
  <vote_result>Nomination Confirmed</vote_result>
  <document>
    <document_congress>119</document_congress>
    <document_type>PN</document_type>
    <document_number>999-1</document_number>
    <document_name>PN999-1</document_name>
    <document_short_title/>
  </document>
  <count>
    <yeas>50</yeas>
    <nays>47</nays>
    <present/>
    <absent>3</absent>
  </count>
  <members>
    <member>
      <member_full>Alsobrooks (D-MD)</member_full>
      <last_name>Alsobrooks</last_name>
      <first_name>Angela</first_name>
      <party>D</party>
      <state>MD</state>
      <vote_cast>Not Voting</vote_cast>
      <lis_member_id>S428</lis_member_id>
    </member>
  </members>
</roll_call_vote>
`;

/** senate-gov-votes-and-crosswalk.md: `cvc_member_data.xml`, Banks's record only. */
export const SENATE_CVC_MEMBER_DATA_XML = `<senators>
  <lastUpdate><date>Saturday, September 26, 2026</date><time>5:00:09 AM EDT</time></lastUpdate>
  <senator lis_member_id="S429">
    <name><prefix>Mr.</prefix><first>Jim </first><last>Banks</last><suffix>        </suffix></name>
    <party>R</party>
    <state>IN</state>
    <homeTown>Columbia City</homeTown>
    <stateRank>2</stateRank>
    <bioguideId>B001299</bioguideId>
    <office>303 Hart </office>
    <committees>
      <committee code="SSAS00">Committee on Armed Services</committee>
    </committees>
  </senator>
</senators>
`;

/** senate-gov-votes-and-crosswalk.md: where a missing vote number redirects (301). */
export const SENATE_VOTE_NOT_AVAILABLE_LOCATION =
  'https://www.senate.gov/legislative/roll-call-vote-not-available.htm';

/** congress-gov-api.md: `/v3/member/congress/119/IN` list item (Shreve), with the verified count. */
export const CONGRESS_MEMBER_LIST_JSON = JSON.stringify({
  members: [
    {
      bioguideId: 'S001229',
      depiction: {
        attribution: 'Image courtesy of the Member',
        imageUrl: 'https://www.congress.gov/img/member/67745f0e0b34857ecc90918b_200.jpg',
      },
      district: 6,
      name: 'Shreve, Jefferson',
      partyName: 'Republican',
      state: 'Indiana',
      terms: { item: [{ chamber: 'House of Representatives', startYear: 2025 }] },
      updateDate: '2026-09-26T07:40:29Z',
      url: 'https://api.congress.gov/v3/member/S001229?format=json',
    },
  ],
  pagination: { count: 11 },
});

/** congress-gov-api.md: the api.data.gov 429 body. */
export const CONGRESS_OVER_RATE_LIMIT_JSON =
  '{"error":{"code":"OVER_RATE_LIMIT","message":"You have exceeded your rate limit. Try again later or contact us for assistance: https://api.congress.gov:443"}}';

/** congress-gov-api.md: without format=json the API answers with an XML `<api-root>` wrapper. */
export const CONGRESS_XML_DEFAULT_BODY =
  '<?xml version="1.0" encoding="utf-8"?>\n<api-root></api-root>';

/** open-states-indiana.md: 403 without a key. */
export const OPENSTATES_MISSING_KEY_JSON =
  '{"detail":"Must provide API Key as ?apikey or X-API-KEY. Login and visit https://openstates.org/account/profile/ for your API key."}';

/** census-geocoder-and-indiana-context.md: the Statehouse response, one district per layer. */
export const GEOCODER_STATEHOUSE_JSON = JSON.stringify({
  result: {
    input: {
      address: { address: '200 W Washington St, Indianapolis, IN 46204' },
      vintage: {
        isDefault: true,
        id: '4',
        vintageName: 'Current_Current',
        vintageDescription: 'Current Vintage - Current Benchmark',
      },
      benchmark: {
        isDefault: true,
        benchmarkDescription: 'Public Address Ranges - Current Benchmark',
        id: '4',
        benchmarkName: 'Public_AR_Current',
      },
    },
    addressMatches: [
      {
        tigerLine: { side: 'R', tigerLineId: '107991471' },
        geographies: {
          '120th Congressional Districts': [
            { GEOID: '1807', STATE: '18', BASENAME: '7', CD120: '07', CDSESSN: '120' },
          ],
        },
        coordinates: { x: -86.161793420796, y: 39.767220924862 },
        matchedAddress: '200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204',
      },
    ],
  },
});

/** The resident input behind {@link GEOCODER_STATEHOUSE_JSON}. */
export const STATEHOUSE_ADDRESS = '200 W Washington St, Indianapolis, IN 46204';
