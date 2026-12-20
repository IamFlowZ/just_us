/** A link a template renders; `href` null when the target page type is not built yet (plain text, §4.3). */
export interface LinkView {
  readonly href: string | null;
  readonly text: string;
}
