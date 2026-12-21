/**
 * The placeholder marker (M2-03 §3.5). Every fact only Dakota could supply was filled on 2026-12-21,
 * so the placeholder registry and its visible marks are gone. The marker stays: `web-check`
 * (check-placeholders.ts) fails on any built page that contains it, so a placeholder typed into
 * the copy or any template later still cannot ship.
 */
export const PLACEHOLDER_MARKER = 'PLACEHOLDER:' as const;
