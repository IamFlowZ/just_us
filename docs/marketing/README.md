# Marketing copy kit

Six templates and the figures they quote. The kit is for publication after M5. Until then, read it as review copy.

```
just marketing             writes review copy, with every source under the text, to docs/marketing/dist/review/
just marketing --publish   writes paste-ready text to docs/marketing/dist/publish/, or refuses and lists why
```

Both write all six files or none. `dist/` is git-ignored: the templates are the source, and the output is made fresh each time.

## Marks in the templates

| Mark | Meaning |
|---|---|
| `{{figures.counts.bills}}` | A value from `figures.json`. Every count, seat number and date comes from there. |
| `{{contact}}` | The corrections address from `packages/web/src/server/methodology/site-operator.ts`. Never type an address. |
| `{{quote}}` | A marked gap in the press release. Replace it, and the mark after it, with a quote, or delete its paragraph. `--publish` refuses while it is there. |
| `{{digest-answer}}` | The FAQ's sentence about the email digest. `DIGEST_SIGNUP_OPEN` in `.env` chooses it: blank, it is not available yet; `true`, readers can ask for it. `--publish` refuses the one that is not true of the site. |
| `[^quote]` | Goes after every quoted sentence, in the press release only: `“First sentence.”[^quote] “Second sentence.”[^quote]` |
| `[^purpose]` | The source of the sentence, from `packages/web/scripts/marketing/marketing-sources.ts`. Every sentence has at least one. |
| `[^no-claim]` | The sentence states no fact. The tests hold a list of these sentences. |

Templates may use headings (`#` to `###`), `- ` lists, paragraphs, `https` links, `**strong**` and simple tables. Anything
else is an error, HTML character references and invisible characters included. A quoted sentence may use the first person. It
still has to pass the checks on neutral words, sentence length and forbidden claims.

## Publication checklist

1. M5 is done, and `https://just-us.fyi/` no longer sends `X-Robots-Tag: noindex`.
2. The switch to the 120th Congress is done, and the site lists Indiana's current members of Congress.
3. No source in `marketing-sources.ts` is `awaiting` another card.
4. Run `psql -At -f docs/marketing/figures.sql` on the production database. Update `counts`, the two vote dates and `reading` in
   `figures.json`, with `"environment": "production"`. A laptop or staging reading is refused.
   Set `digestSignupOpen` in `reading` to `true` only if `host.env` on that server has `DIGEST_SIGNUP_OPEN=true` and the
   results page of a lookup shows the sign-up form.
5. Check `launchMonth`. If the launch moved, change it in `figures.json`.
6. Replace `{{quote}}` in `press-release.md` and mark every quoted sentence `[^quote]`, or delete the paragraph.
7. Run `just test packages/web/scripts/marketing`, then `just marketing --publish`. It repeats the word and claim checks. A
   refusal also deletes the last `dist/publish/`, so old copy cannot be posted by mistake.
8. In the published press release, change the dateline's date to AP style by hand: "Jan. 5", not "January 5, 2027".
9. Read the output once from top to bottom, then post it.

`--publish` works only on the day of the reading, so steps 4 and 7 happen on the same day. The social posts hold no record
counts, so posts made on launch day stay correct through launch week.

## Images for the social posts

A link to the home page previews as the home card. Where the alt text names another card, attach that image from the site so
the picture and the alt text match.

| Post | Image to attach |
|---|---|
| Launch week, post 2 | `https://just-us.fyi/share/lookup-v1.png` |
| Launch week, post 3 | `https://just-us.fyi/share/bill-v1.png` |
| Launch week, post 4 | `https://just-us.fyi/share/methodology-v1.png` |
| Session start, post 2 | `https://just-us.fyi/share/vote-v1.png` |
| Session start, post 3 | `https://just-us.fyi/share/bill-v1.png` |

The other posts use the home card, which the link preview already shows.
