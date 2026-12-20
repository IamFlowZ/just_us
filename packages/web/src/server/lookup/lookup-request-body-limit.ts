/**
 * The largest lookup request body the server reads: one short field needs far less. Its own
 * dependency-free module because astro.config.ts imports it (the config loads before workspace
 * sources resolve); LOOKUP_SETTINGS.requestBodyLimitBytes is this value.
 */
const BYTES_PER_KIBIBYTE = 1_024;

export const LOOKUP_REQUEST_BODY_LIMIT_BYTES = 16 * BYTES_PER_KIBIBYTE;
