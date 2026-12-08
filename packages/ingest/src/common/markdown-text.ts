/** Escaping plain official text for Markdown bodies (`summaries.body_markdown`). Pure. */

/** Characters that would start Markdown formatting or HTML if left in text. */
const MARKDOWN_SPECIAL = /[\\*_`[\]]/g;

/**
 * Escapes text so it renders literally: HTML-significant characters as entities, Markdown ones
 * with '\'. Shared by the CRS mapper (text nodes of its HTML) and the LSA digest mapper.
 */
export function escapeMarkdownText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(MARKDOWN_SPECIAL, (character) => `\\${character}`);
}
