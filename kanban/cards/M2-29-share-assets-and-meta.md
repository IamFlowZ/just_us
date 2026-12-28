---
id: M2-29
title: "Share assets: Open Graph and Twitter card per page type, favicon set, home meta description"
milestone: M2
status: research
depends_on: []
branch: null
approvals:
  design: null
  final: null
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
- [ ] Every page type emits `og:title`, `og:description`, `og:image` (with width/height and alt), `twitter:card`.
- [ ] Card images are produced in the build (deterministic bytes for the same input), ≤ 40 KiB each, 6,844 pages
      must not add more than a few seconds to the build (per-type templates, not per-page renders, unless cheap).
- [ ] Favicon set validated by the HTML checker; manifest present; no external requests added.
- [ ] A link preview test parses the built HTML and asserts the tags per page type.

## Log
- 2026-12-28 filed from Dakota's request. Research started.
