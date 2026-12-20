/** Which pages a read returns. 'keys' exists for fixture recording and tests; the build always reads 'all'. */
export type PageSelection<Key> =
  | { readonly kind: 'all' }
  | { readonly kind: 'keys'; readonly keys: readonly Key[] };

/** Every page of a type. */
export const ALL_PAGES = { kind: 'all' } as const satisfies PageSelection<never>;
