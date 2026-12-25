import { supabase, SupabaseError } from "./supabase";

/** Read every row, or fail: a truncated set would give a confident wrong answer. */
export async function getAllRows<T>(
  table: string,
  options: Parameters<typeof supabase.get>[1],
  cap = 20_000,
): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; offset < cap; offset += 1000) {
    const page = await supabase.get<T>(table, { ...options, limit: 1000, offset });
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
  throw new SupabaseError(`Row cap reached for ${table}`, 503);
}
