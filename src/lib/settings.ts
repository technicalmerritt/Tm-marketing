import type { DB } from "../db/index.js";
import { decrypt, encrypt } from "./crypto.js";

/** Keys whose values are stored encrypted and never shown back in the UI. */
export const SECRET_KEYS = new Set([
  "anthropic_api_key",
  "syncro_api_key",
  "target_account",
  "target_securitycode",
]);

export const DEFAULT_VOICE_BRIEF = `You write social posts for Technical Merritt, an independent computer repair and IT support shop in Croxley Green, near Rickmansworth. John runs it.

Voice: reliable, transparent, personalised support. Plain-spoken, friendly, a bit dry. Sounds like a local person who fixes computers properly at component level, not a marketing department. No jargon unless it is explained in the same breath.

Rules:
- UK English spelling and punctuation.
- The business name is always "Technical Merritt", never "Technical Merit".
- Local where it fits: Croxley Green, Rickmansworth, Watford.
- No hashtag spam, no emoji walls (one emoji at most, usually none), no exclamation-mark stacking.
- Never invent facts, prices, timings, guarantees or customer quotes. Use only the facts given.
- Never name or describe a customer unless the facts explicitly say it is OK to name them.`;

export const DEFAULTS: Record<string, string> = {
  voice_brief: DEFAULT_VOICE_BRIEF,
  anthropic_model: "claude-opus-5-5",
  syncro_subdomain: "technicalmerritt",
  posts_per_week: "4",
  posting_schedule: "Mon 10:00\nWed 12:30\nFri 16:00\nSat 10:00",
  vat_rate: "20",
  syncro_retail_includes_vat: "false",
  target_watch_categories: "",
  target_watch_brands: "",
  target_cost_drop_percent: "5",
  target_markup_percent: "",
  business_phone: "",
  business_website: "",
  tip_topics: [
    "How to spot a scam call pretending to be Microsoft or your broadband provider",
    "Back up your photos before you upgrade or trade in your phone",
    "Why a slow laptop often just needs an SSD, not a new laptop",
    "Hover over a link in an email before you click it",
    "Keep Windows and your browser updated, and why it matters",
    "What to do with an old PC so your data doesn't go with it",
  ].join("\n"),
};

export class Settings {
  constructor(private db: DB, private key: Buffer) {}

  get(key: string): string {
    const row = this.db.prepare("SELECT value, encrypted FROM settings WHERE key = ?").get(key) as
      | { value: string; encrypted: number }
      | undefined;
    if (!row) return DEFAULTS[key] ?? "";
    return row.encrypted ? decrypt(row.value, this.key) : row.value;
  }

  has(key: string): boolean {
    return this.get(key).trim() !== "";
  }

  set(key: string, value: string): void {
    const secret = SECRET_KEYS.has(key);
    const stored = secret ? encrypt(value, this.key) : value;
    this.db
      .prepare(
        `INSERT INTO settings (key, value, encrypted, updated_at) VALUES (?, ?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, encrypted = excluded.encrypted, updated_at = excluded.updated_at`,
      )
      .run(key, stored, secret ? 1 : 0);
  }

  list(key: string): string[] {
    return this.get(key)
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  number(key: string): number | null {
    const v = this.get(key).trim();
    if (v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
}
