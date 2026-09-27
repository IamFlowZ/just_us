/**
 * Column builders shared by every table (design rules 1 and 5). Each helper returns a fresh
 * builder because Drizzle builders are mutable and must not be shared between tables.
 */
import type { HasDefault, IsPrimaryKey, NotNull } from 'drizzle-orm';
import {
  type PgTimestampBuilderInitial,
  type PgUUIDBuilderInitial,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

/** `id uuid primary key default gen_random_uuid()`: the surrogate key of every table. */
export function surrogateKeyColumn(): HasDefault<
  IsPrimaryKey<NotNull<PgUUIDBuilderInitial<'id'>>>
> {
  return uuid('id').primaryKey().defaultRandom();
}

/** `timestamptz` for an instant that may be unknown. */
export function timestamptzColumn<TName extends string>(
  name: TName,
): PgTimestampBuilderInitial<TName> {
  return timestamp(name, { withTimezone: true });
}

/** `created_at timestamptz not null default now()`. */
export function createdAtColumn(): HasDefault<NotNull<PgTimestampBuilderInitial<'created_at'>>> {
  return timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
}

/** `updated_at timestamptz not null default now()`; loaders set it only when they rewrite a row. */
export function updatedAtColumn(): HasDefault<NotNull<PgTimestampBuilderInitial<'updated_at'>>> {
  return timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
}
