/**
 * Row types for the columns a mapper owns: every listed column present and never `undefined`
 * (the loaders reject `undefined` for a managed column, because Drizzle would write its default).
 */
export type OwnedColumns<TInsert, TKey extends keyof TInsert> = {
  readonly [Key in TKey]-?: Exclude<TInsert[Key], undefined>;
};
