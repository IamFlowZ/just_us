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
| `{{quote}}` | A marked gap in the press release. Replace it with a quote, or delete its paragraph. `--publish` refuses while it is there. |
| `[^purpose]` | The source of the sentence, from `packages/web/scripts/marketing/marketing-sources.ts`. Every sentence has at least one. |
| `[^no-claim]` | The sentence states no fact. The tests hold a list of these sentences. |

Templates may use headings (`#` to `###`), `- ` lists, paragraphs, `https` links, `**strong**` and simple tables. Anything
else is an error. A quote is held to the same checks as the rest of the kit: neutral words, short sentences, no first person.

## Publication checklist

1. M5 is done, and `https://just-us.fyi/` no longer sends `X-Robots-Tag: noindex`.
2. M2-25 and M2-29 are merged, and no source in `marketing-sources.ts` is `awaiting`. Replace each one with a pinned quote, and
   correct the copy if the final wording differs.
3. Run `figures.sql` on the instance that serves the site. Update `counts`, the two vote dates and `reading` in `figures.json`.
4. Check `launchMonth`. If the launch moved, change it in `figures.json`.
5. Replace `{{quote}}` in `press-release.md`, or delete its paragraph.
6. Run `just test packages/web/scripts/marketing`, then `just marketing --publish`.
7. Read the output once from top to bottom, then post it.

`--publish` works only on the day of the reading, so steps 3 and 6 happen on the same day. The social posts hold no record
counts, so posts made on launch day stay correct through launch week.
