# Licence options and methodology page copy (M2-03)

Research date: 2026-11-15. Labels: **verified live** = URL fetched on this date (HTTP 200; AGPL summary text read); **from docs** = known licence text or published guidance, cited by URL; **inference** = reasoning, flagged for Dakota. Not legal advice. No LICENSE file is created by this note.

## Summary

- A licence cannot enforce editorial rules (neutrality, privacy). Copyleft can only force forks to publish their source; trademark and a published fork policy are the tools that touch the brand and expectations. (from docs, inference)
- AGPL-3.0 is the only option of the five whose obligation triggers on running a modified version as a network service, which is how a web civic tool is reused. (verified live: choosealicense says "When a modified version is used to provide a service over a network, the complete source code of the modified version must be made available.")
- A fork under AGPL must publish its changes, so a fork that removes privacy protections or injects editorial text would be visible and diffable. It would not be prevented.
- GPL-3.0 has no network clause: a hosted fork can stay private. MPL-2.0 is file-level copyleft with the same gap. Apache-2.0 and MIT impose no source-sharing duty.
- Apache-2.0 has an express patent grant; MIT has none; GPL-3.0, AGPL-3.0 and MPL-2.0 also carry patent grants.
- Contributions: DCO (sign-off) is lightweight and keeps contributors as copyright holders; a CLA lets the owner relicense later, which matters if the project ever moves to a foundation or wants a dual licence. Under AGPL a DCO-only project can never relicense without every contributor's consent.
- Another civic group can reuse AGPL code freely for a hosted site, as long as it publishes its own modifications under AGPL. It cannot fold the code into a proprietary product. A government vendor may refuse AGPL by policy (inference).
- A 501(c)(3) can own copyright and hold any of these licences; fiscal sponsors and foundations generally accept all five. AGPL is not on typical "grant-blocking" lists, but some funders and corporate programmes prefer permissive (inference).
- Cloud credit programmes (AWS Open Source Credits, Google, Azure) key on the licence being OSI-approved, which all five are; confirm the current programme terms before applying (from docs, not verified live).
- Dependencies are not an obstacle: the project's stack (Drizzle, zod, pino, Astro, Vitest) is MIT/Apache-style; combining with AGPL code is permitted in that direction (inference; licence audit of the lockfile not run).
- Content (the methodology copy, any published data) is not covered well by software licences. A separate content licence (e.g. CC BY 4.0) is a decision to flag. Upstream data: Congress.gov, GovInfo and senate.gov are US government works; Open States data is CC0 and the IGA text is state-published (from docs; Open States terms not re-verified here).

## Part 1: Licence comparison

Sources (all fetched 2026-11-15 and returned 200):
- choosealicense AGPL-3.0: https://choosealicense.com/licenses/agpl-3.0/ ; MPL-2.0: https://choosealicense.com/licenses/mpl-2.0/
- OSI AGPL-3.0: https://opensource.org/license/agpl-v3
- FSF "Why the Affero GPL": https://www.gnu.org/licenses/why-affero-gpl.html ; FSF licence list: https://www.gnu.org/licenses/license-list.html ; GPL FAQ: https://www.gnu.org/licenses/gpl-faq.html
- Developer Certificate of Origin: https://developercertificate.org/
- USPTO trademarks: https://www.uspto.gov/trademarks
- AWS open source blog (credit programme context): https://aws.amazon.com/blogs/opensource/

| | AGPL-3.0 | GPL-3.0 | MPL-2.0 | Apache-2.0 | MIT |
|---|---|---|---|---|---|
| Copyleft scope | Whole work | Whole work | Per file | None | None |
| Triggered by network use | Yes | No (distribution only) | No | n/a | n/a |
| Patent grant | Yes | Yes | Yes | Yes | No (implied only) |
| Fork may go proprietary | No | Yes if only hosted | Partly (new files) | Yes | Yes |
| Fork must publish changes | Yes, to users of the service | Only if it distributes | Changed MPL files | No | No |
| Fits civic "reuse" | Good, with source-sharing | Good for downloads, weak for hosted | Good compromise | Easiest | Easiest |
| Contributor relicensing | Needs CLA or consent | Same | Same | Same | Same |

(from docs; table is a summary of the licence texts, rows verified only against choosealicense for AGPL and MPL.)

### Trade-offs by audience

**Other civic groups.** AGPL: a nonprofit in another state can run a fork with no friction if it publishes its changes, which civic groups usually do anyway. The cost lands on groups that want to embed code in a proprietary stack or use a private paid fork; some institutional or government IT policies bar AGPL (inference). MIT/Apache: no friction, no reciprocity. MPL: small friction, reciprocity only for edited files, so a fork can add private files.

**Future 501(c)(3).** Any of the five can be assigned or held by a nonprofit. Fiscal sponsors usually only need clear ownership and a contribution policy. Relicensing later (for example to a foundation's preferred licence) needs all copyright holders: trivial while Dakota is the only author, hard after outside contributions under DCO only. A CLA (or copyright assignment) preserves that option; a DCO does not (from docs: developercertificate.org; inference on consequences).

**Cloud credit programmes.** Programmes cited in vendor blogs reward OSI-approved projects; none of the five is excluded on that basis. Terms change; check before applying (not verified live).

### What a licence cannot do, and what can

- A copyright licence governs copying and distribution of code. It cannot require a fork to stay neutral, to avoid storing addresses, or to avoid generated text. Adding such a clause would make the licence non-OSI-approved (from docs: the OSI Open Source Definition bars restrictions on fields of endeavour; https://opensource.org/osd).
- AGPL's contribution here is transparency: a hosted fork's modifications must be offered to its users, so deviations can be seen. It does not stop them.
- **Trademark** on the name "just_us" (and logo) is the lever that works: anyone may fork the code, but a fork that changes the rules cannot present itself as just_us. Unregistered common-law use gives some protection; federal registration (USPTO) is stronger and is a cost/decision for Dakota. A written trademark policy should say what forks may call themselves.
- **A published fork policy / code of conduct for forks** (for example: "to use the name or say 'based on just_us', keep the privacy rules and the no-judgement summary rule; otherwise rename") is guidance backed by the trademark, not by the licence.
- Neutrality also depends on content, which software licences do not cover; a CC BY (or similar) licence on published copy and a rule that the official summary block is reproduced unaltered are separate decisions (flag).

### Recommendation (five sentences)

AGPL-3.0 with a DCO or CLA, plus a trademark policy on the name, matches the goal best. The project is a hosted web service, and AGPL is the only licence of the five that obliges a hosted fork to publish its changes, which makes any removal of privacy or neutrality protections visible to that fork's users. It cannot prevent such changes, so the name-and-fork policy carries the real enforcement. A CLA rather than a bare DCO is the option that keeps a later move to a 501(c)(3) or a different licence possible, at the cost of some contributor friction. The price of AGPL is that some institutions and commercial users will not touch it, which is acceptable for a project whose reuse audience is civic groups, but it is the trade-off Dakota must weigh against MIT/Apache's wider adoption.

Runner-up if wide adoption outranks forced reciprocity: Apache-2.0 (patent grant, nonprofit-friendly) with the same trademark policy.

## Part 2: Methodology page copy (draft)

Target: grade 8, short sentences, headings, no idioms. Square brackets mark facts only Dakota has. The page is for the M2-06 layout; heading levels are suggestions to keep.

---

# How just_us works

## What just_us is

just_us shows you what your own lawmakers have done. It lists the bills they wrote or co-sponsored. It shows how they voted. It links each bill to its official summary.

You enter an address. We find your five lawmakers: your US House member, your two US senators, your Indiana state senator, and your Indiana state representative.

## What just_us is not

just_us does not tell you what to think. We do not say a bill is good or bad. We do not say a vote was right or wrong.

just_us does not write its own summaries. Every summary on this site was written by a government office. We show it word for word and name the office.

just_us is not a government website. It is not tied to any party, candidate, or campaign.

just_us covers Indiana only. It does not cover committee votes.

## Where our facts come from

Every fact comes from a public source. We show the source on each page.

- **Congress.gov** gives us federal bills, sponsors, co-sponsors, actions, and House votes. It is run by the Library of Congress.
- **GovInfo** gives us the text of federal bills. It is run by the US Government Publishing Office.
- **senate.gov** gives us US Senate votes.
- **Open States** gives us Indiana lawmakers, bills, sponsors, actions, and floor votes. It collects them from the Indiana General Assembly.
- **US Census Bureau Geocoder** turns your address into your district numbers.

## Official summaries

For federal bills, the summary comes from the Congressional Research Service (CRS). CRS is part of the Library of Congress. It is nonpartisan.

For Indiana bills, the summary comes from the Legislative Services Agency (LSA). LSA is the nonpartisan staff office of the Indiana General Assembly. [Dakota: confirm this line after card M2-11 lands; until then Indiana bills show no summary.]

Some bills do not have a summary yet. When that happens, we say so. We do not fill the gap with our own words.

We do not use generated text. No computer program writes any summary or description on this site.

## How often the data updates

[Dakota: confirm cadence before publishing.] We check our sources [every day]. A new vote or bill can take up to [one day] to appear.

Open States can be slow to add votes. A vote may appear a few days after it happens. Each page shows the date we last checked.

Our digest email is sent weekly while the Indiana legislature is in session. It is sent monthly at other times. If nothing important happened, we skip it.

## What we store

We store:

- Your email address, if you sign up for the digest.
- Your five district numbers.

That is all we keep about you.

## What we never store

We never store:

- Your street address.
- Your coordinates (the map point of your address).
- Your ZIP code.
- Your IP address.

Your address is sent to one place: the US Census Bureau Geocoder. It sends back your district numbers. We keep the numbers and drop the address. We do not write your address in our logs.

We do not sell your email address. We do not share it. [Dakota: confirm; add the email provider name once chosen, M4.]

The Census Bureau may correct a wrong ZIP code or street name. We show you the address it matched so you can check it.

## How to report an error

If something on a page looks wrong, tell us. Please include the web address of the page and what looks wrong.

Email: [correction address]. [Dakota: choose an address and a target reply time.]

We fix errors in our own work quickly. If the mistake is in the source, we also tell you how to report it to the source.

We publish a list of corrections here: [link, or "none yet"].

## Who runs just_us and how it is paid for

just_us is run by [name or organisation]. [Dakota: one or two sentences on who you are and why you built this; state any political affiliations or employers that a reader would expect to know.]

It is paid for by [funding source, for example: the owner's own money; donations; a grant]. [Dakota: list any funders. If none, say "no one else funds this."] We do not accept money from political campaigns, parties, or lawmakers. [Dakota: confirm this policy.]

## Open source

The code is open source under the [licence name] licence. You can read it and reuse it. The code is at [repository link].

The name "just_us" is a trademark of [owner]. A copy of this project may use the code but must use another name unless it follows our rules for forks: [link to fork policy]. [Dakota: include only if a trademark and fork policy are adopted.]

---

### Readability notes
- Sentences are mostly under 16 words. Terms needing a gloss at first use: "co-sponsor", "floor vote", "district". Inference: a reading-level check (e.g. Flesch-Kincaid) was not run; run one on the final text.
- "just_us" appears with the underscore in running text; screen readers may read it as "just underscore us". Flag for M2-06's accessibility pass (inference).
- No idioms used; avoid adding "on the record", "fall through the cracks" and similar.

## Facts the copy depends on, checked against the repo
- Sources, privacy and summary rules above match CLAUDE.md (resolved districts and email stored; address, coordinates, ZIP, IP never stored; Census Geocoder the only recipient of an address; summaries are official CRS/LSA only; digest weekly in session, monthly otherwise, skipped when nothing significant).
- Open States "votes may lag" matches docs/research/open-states-indiana.md and CLAUDE.md (`updated_since` does not reflect new votes; weekly rescan).
- Committee votes are out of MVP scope (CLAUDE.md).

## Gaps and risks
- Only Dakota knows: who runs the project and how it is funded; the corrections email and reply time; update cadence promised; whether to register the trademark; funder/campaign policy; email provider; whether the code repo is public yet and its URL.
- The Indiana LSA summary sentence depends on M2-11 (not yet landed; M2-01 research pending).
- The cloud-credit and institutional-policy statements about AGPL were not verified live; programme terms change.
- Licence audit of dependencies (all workspaces) was not performed.
- Open States' data licence and attribution terms were not re-read in this card; check before stating a licence for upstream data on the page.
- Not legal advice; a lawyer or fiscal sponsor may want to review the trademark policy and CLA wording.
