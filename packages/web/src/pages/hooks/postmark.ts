/**
 * Postmark's bounce, complaint and unsubscribe events. Wiring only. Caddy lets nothing but Postmark's
 * addresses reach it; the handler never throws.
 */
import type { APIRoute } from 'astro';
import { handlePostmarkWebhook } from '@/server/postmark-webhook/handle-postmark-webhook';
import { getWebhookServices } from '@/server/postmark-webhook/webhook-services';

export const prerender = false;

/** Every method, so that a GET is the handler's bare 404 and not Astro's console warning. */
export const ALL: APIRoute = ({ request }) => handlePostmarkWebhook(getWebhookServices, request);
