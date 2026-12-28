---
id: M2-29
title: "Share assets: Open Graph and Twitter card per page type, favicon set, home meta description"
milestone: M2
status: done
depends_on: []
branch: card/M2-29-share-assets
approvals:
  design:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; labels and home description confirmed at gate 2 (public copy)."

  final:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; tester PASS (54 tests), reviewer APPROVE, review fixes 034064b/21b6c72/1624f1c. Labels, home description, cards and icons listed for Dakota's eye at gate 2."

created: 2026-12-28
updated: 2026-12-28
---
## Goal
Dakota (2026-12-28) asked for site assets so shared links look right: Open Graph / Twitter card metadata and images per
page type (home, lookup, legislator, bill, vote, methodology), a favicon set (SVG, ICO, apple-touch, manifest icons),
and a tagline / meta description for the home page. Constraints: generated at build time with no third-party service,
self-hosted, counted in the page weight budget (images are not part of the HTML budget but must be small: target
≤ 40 KiB per card image), text-only designs that stay legible at 1200×630 and respect the neutrality rule (no party
colours or imagery that judges). Alt text for every image. Project voice.

## Acceptance criteria
- [x] Every page type emits `og:title`, `og:description`, `og:image` (with width/height and alt), `twitter:card`.
- [x] Card images are produced in the build (deterministic bytes for the same input), ≤ 40 KiB each, 6,844 pages
      must not add more than a few seconds to the build (per-type templates, not per-page renders, unless cheap).
- [x] Favicon set validated by the HTML checker; manifest present; no external requests added.
- [x] A link preview test parses the built HTML and asserts the tags per page type.

## Log
- 2026-12-28 filed from Dakota's request. Research started.
- 2026-12-28 research done (`docs/research/M2-29-share-assets.md`): no page has canonical/OG/Twitter/favicon/manifest tags and there is no `public/`; the jobs image has no fonts (SVG text renders tofu; glyph outlines via fontkitten → SVG paths → sharp render identically on macOS and in the container, 15 KiB); sharp and fontkitten are transitive deps of astro; per-page renders would cost 9–17 min on the box, per-type a few seconds; nine page types, not six. Decisions: per-type images (nine) plus the page name in `og:title`/alt only; regular weight only; one light theme, neutral ink/paper colours, no blue link colour; favicon mark = lowercase "ju" monogram in the body font, no logo yet; `og:type`, `og:url` added to the AC; vote meta description capped at 160 chars; home meta "Plain-English summaries" corrected here. Moved to design.
- 2026-12-28 design done (`docs/design/M2-29-share-assets-and-meta.md`): required `share` prop on base layout, pure `buildShareHead`, prerendered endpoint for nine greyscale card images at `/share/<type>-v1.png` (greyscale PNGs byte-identical across macOS/container; palette ones were not), `just web-icons` writes the committed "ju" icon set + maskable 512, vote description capped at 160 via `truncateAtWord`, new web-check step `check-share-assets`, Caddy header rule for `.webmanifest`. New dev dependencies: sharp 0.35.6 and fontkitten 1.0.3 (already transitive; lockfile gains two lines). Orchestrator picks: legislator label "An Indiana legislator"; other labels as proposed. Gate 1 recorded; implementation queued behind the running cards (≤3 agents).
- 2026-12-28 implementation started.
- 2026-12-28 implemented (30b767b..6d8ee6a): share prop + buildShareHead, nine greyscale cards at /share/<type>-v1.png (≤16.3 KiB, byte-identical macOS/container), `just web-icons` icon set + manifest, vote description cap (524 cut), home title/description constants, `check-share-assets`, Caddy manifest type + asset map rows. Build +0.4 s. just check green (node 8,707 / web 2,803 / build 74). New dev deps sharp 0.35.6, fontkitten 1.0.3. To testing + review.
- 2026-12-28 testing PASS (4/4 ACs; EC2-hostname foot line minor) and review APPROVE (cut descriptions lost bill citations: fixed 034064b; comment and synthetic-dist fixes 21b6c72; wide host omitted from the image 1624f1c). Design amended; CLAUDE.md gains `just web-icons`. Merged.
- 2026-12-28 deployed to staging (a657f57, release 20261228T170428Z-a657f57, 38/38 smoke PASS): icon.svg, favicon.ico, manifest (application/manifest+json), apple-touch-icon and nine /share/*-v1.png serve with correct types; legislator page carries og:type/url/title/description/image(+type/width/height/alt); asset requests classify as `asset` in the access log.
