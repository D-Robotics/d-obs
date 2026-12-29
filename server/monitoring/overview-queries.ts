// All callers supply static migration declarations, never names or SQL from requests.
// Even ADD COLUMN IF NOT EXISTS takes AccessExclusive before checking the column.
// A queued ALTER behind pg_dump's AccessShare also blocks later table-size reads.
type ColumnType = "text not null default 'private'" | 'bigint not null default 1'
  | 'text null' | 'timestamptz null' | 'jsonb null' | 'int not null default 0'
  | "text not null default 'platform'" | "jsonb not null default '{}'::jsonb";

export function addMissingColumn(table: string, column: string, type: ColumnType): string {
  if (!/^studio_[a-z_]+$/.test(table) || !/^[a-z_]+$/.test(column)) throw new Error('invalid_schema_identifier');
  // Keep IF NOT EXISTS on the slow path for a concurrent installation. Bound the
  // wait on a genuinely old schema, preserving a caller's shorter transaction limit.
  return `do $upgrade$
    declare previous_timeout text := current_setting('lock_timeout');
    begin
      if not exists (
        select from pg_catalog.pg_attribute
        where attrelid = 'public.${table}'::regclass and attname = '${column}'
          and attnum > 0 and not attisdropped
      ) then
        if (select setting::int from pg_catalog.pg_settings where name = 'lock_timeout') not between 1 and 750 then
          perform set_config('lock_timeout', '750ms', true);
        end if;
        alter table public.${table} add column if not exists ${column} ${type};
        perform set_config('lock_timeout', previous_timeout, true);
      end if;
    end;
  $upgrade$`;
}

// Share only concurrent work. No snapshot (including a rejection) survives settlement.
// Call after access checks, before attaching request-specific trace pages or locators.
export function concurrentRead<T>(name: 'database' | 'overview', read: (key: number) => Promise<T>) {
  const pending = new Map<number, Promise<T>>();
  return (hours: number): Promise<T> => {
    const existing = pending.get(hours);
    if (existing) return existing;
    const start = Date.now();
    const result = Promise.resolve().then(() => read(hours)).catch((error: unknown) => {
      const code = (error as { code?: unknown } | null)?.code;
      const reason = code === '55P03' ? 'lock_timeout' : code === '57014' ? 'query_cancelled'
        : code === '53300' ? 'connections_exhausted' : 'read_failed';
      console.warn('[observability-read]', name, reason, Date.now() - start, 'ms');
      throw error;
    }).finally(() => pending.delete(hours));
    pending.set(hours, result);
    return result;
  };
}
