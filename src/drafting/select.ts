import type { DB } from "../db/index.js";

export interface Candidate {
  id: number;
  source_type: "ticket" | "product" | "photo" | "offer" | "hook";
  score: number;
}

type Slot = "job" | "sell" | "tip";

const slotOf = (c: Candidate): Slot =>
  c.source_type === "ticket" || c.source_type === "photo" ? "job" : c.source_type === "hook" ? "tip" : "sell";

/**
 * Picks n items (clamped to 3–5): at least one real job, one product or offer, and one tip,
 * scam warning or calendar hook where available, then the highest scores for the rest.
 */
export function selectMix(candidates: Candidate[], n: number): Candidate[] {
  const target = Math.min(5, Math.max(3, Math.round(n)));
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const picked: Candidate[] = [];
  for (const slot of ["job", "sell", "tip"] as Slot[]) {
    const best = sorted.find((c) => slotOf(c) === slot && !picked.includes(c));
    if (best) picked.push(best);
  }
  for (const c of sorted) {
    if (picked.length >= target) break;
    if (!picked.includes(c)) picked.push(c);
  }
  return picked.slice(0, target);
}

/**
 * Items eligible this week: anonymised, and not drafted recently.
 * Jobs, photos and products are drafted once ever; offers, hooks and tips can come back after 30 days.
 */
export function loadCandidates(db: DB, now = new Date()): Candidate[] {
  const fresh = new Date(now.getTime() - 14 * 86_400_000).toISOString().replace("T", " ").slice(0, 19);
  const recent = new Date(now.getTime() - 30 * 86_400_000).toISOString().replace("T", " ").slice(0, 19);
  return db
    .prepare(
      `SELECT id, source_type, score FROM content_items ci
       WHERE anonymised_summary IS NOT NULL AND trim(anonymised_summary) <> ''
         AND (source_type IN ('offer','hook') OR created_at >= ?)
         AND NOT EXISTS (
           SELECT 1 FROM posts p WHERE p.content_item_id = ci.id AND (
             (ci.source_type IN ('ticket','photo','product') AND p.status <> 'expired')
             OR p.created_at >= ?
           )
         )`,
    )
    .all(fresh, recent) as unknown as Candidate[];
}
