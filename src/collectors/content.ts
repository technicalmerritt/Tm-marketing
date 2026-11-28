import type { DB } from "../db/index.js";

export interface ContentInput {
  source_type: "ticket" | "product" | "photo" | "offer" | "hook";
  source_ref: string;
  source_url?: string | null;
  raw_summary: string;
  /** null means anonymisation failed: the item is stored but never drafted. */
  anonymised_summary: string | null;
  facts?: Record<string, unknown>;
  ok_to_name?: boolean;
  score: number;
  photo_path?: string | null;
}

/** Inserts or refreshes a content item. ok_to_name is never overwritten here (John sets it). */
export function upsertContentItem(db: DB, c: ContentInput): number {
  const row = db
    .prepare(
      `INSERT INTO content_items (source_type, source_ref, source_url, raw_summary, anonymised_summary, facts_json, ok_to_name, score, photo_path)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_type, source_ref) DO UPDATE SET
         source_url = excluded.source_url, raw_summary = excluded.raw_summary,
         anonymised_summary = excluded.anonymised_summary, facts_json = excluded.facts_json,
         score = excluded.score, photo_path = COALESCE(excluded.photo_path, content_items.photo_path)
       RETURNING id`,
    )
    .get(
      c.source_type,
      c.source_ref,
      c.source_url ?? null,
      c.raw_summary,
      c.anonymised_summary,
      JSON.stringify(c.facts ?? {}),
      c.ok_to_name ? 1 : 0,
      c.score,
      c.photo_path ?? null,
    ) as { id: number };
  return row.id;
}
