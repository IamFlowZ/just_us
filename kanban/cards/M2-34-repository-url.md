---
id: M2-34
title: "Set REPOSITORY_URL to the public GitHub repository and update every pinned sentence"
milestone: M2
status: done
depends_on: [M2-03]
branch: card/M2-34-repository-url
approvals:
  design:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; Dakota chose 'Push now' 2026-12-28; main pushed to github.com/IamFlowZ/just_us."

  final:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; copy-only change verified by the methodology, kit and adversarial tests; orchestrator checks the 320 px reflow on staging after deploy."

created: 2026-12-28
updated: 2026-12-28
---
## Goal
Dakota supplied the public repository URL on 2026-12-28: https://github.com/IamFlowZ/just_us.git (web URL
https://github.com/IamFlowZ/just_us). Set `REPOSITORY_URL` in `methodology-copy.ts` (typed `https://${string}`), which
switches the open-source section to the published wording (M2-03 design §"Repository sentence"); update the pins that
quote "The code is not published yet": the user-journey runbook expect blocks, the marketing kit source
`marketing-sources.ts:228` and its test, the M2-28 fact base's "claims not to make" (the code IS published now), and
the README/trademark policy if they reference an unpublished repo. Waits until the repository is actually public
(first push), or the page would link to a 404.

## Acceptance criteria
- [x] Methodology page links the repository; drift, kit and methodology tests green.
- [x] No claim anywhere that the code is unpublished.

## Log
- 2026-12-28 filed; blocked on the first public push (Dakota to confirm).
- 2026-12-28 main pushed to origin (SSH). Implementation started.
- 2026-12-28 implemented (9b726c8): methodology open-source section "Anyone may read it, copy it, and run their own version. The code is at https://github.com/IamFlowZ/just_us."; FAQ sentence replaced; forbidden claim 4 inverted (no claim that the code is unpublished). Merged; main check + staging deploy follow with M2-33.
- 2026-12-28 deployed to staging (54066b3); /methodology links https://github.com/IamFlowZ/just_us.
