/** Copies a page plan's status and headers to Astro's response; the page then renders its view. */
import type { NotFoundPlan, SubscribePagePlan } from './subscribe-response.js';

/** `Astro.response`. */
export interface MutablePageResponse {
  status?: number;
  statusText?: string;
  readonly headers: Headers;
}

export function applyPagePlan(
  response: MutablePageResponse,
  plan: SubscribePagePlan | NotFoundPlan,
): void {
  response.status = plan.status;
  // Empty, so Node sends the standard reason phrase ("429 Too Many Requests", not "429 OK").
  response.statusText = '';
  for (const [name, value] of Object.entries(plan.headers)) {
    response.headers.set(name, value);
  }
}
