/** Content sources that live in the app itself: offers, calendar hooks, evergreen tips, bench photos. */
import type { DB } from "../db/index.js";
import { anonymise } from "../lib/anonymise.js";
import type { Settings } from "../lib/settings.js";
import { upsertContentItem } from "./content.js";

export function collectOffers(db: DB): number {
  const offers = db.prepare("SELECT * FROM offers WHERE active = 1").all() as {
    id: number; title: string; detail: string | null; price: string | null;
  }[];
  for (const o of offers) {
    const text = [o.title, o.detail].filter(Boolean).join(". ");
    upsertContentItem(db, {
      source_type: "offer",
      source_ref: `offer:${o.id}`,
      raw_summary: text,
      anonymised_summary: text,
      facts: { offer: o.title, public_price_inc_vat: o.price },
      score: 4,
    });
  }
  return offers.length;
}

/** Hooks in the next 14 days. Score rises as the date gets closer. */
export function collectHooks(db: DB, now = new Date()): number {
  const today = now.toISOString().slice(0, 10);
  const horizon = new Date(now.getTime() + 14 * 86_400_000).toISOString().slice(0, 10);
  const hooks = db.prepare("SELECT * FROM hooks WHERE date >= ? AND date <= ? ORDER BY date").all(today, horizon) as {
    id: number; date: string; title: string; note: string | null;
  }[];
  for (const h of hooks) {
    const days = Math.round((Date.parse(h.date) - Date.parse(today)) / 86_400_000);
    const text = [h.title, h.note].filter(Boolean).join(". ");
    upsertContentItem(db, {
      source_type: "hook",
      source_ref: `hook:${h.id}`,
      raw_summary: text,
      anonymised_summary: text,
      facts: { date: h.date, days_away: days, hook: h.title, opening_hours_note: h.note },
      score: days <= 7 ? 9 : 6,
    });
  }
  return hooks.length;
}

/** Evergreen tips and scam warnings from the tip list in settings. */
export function collectTips(db: DB, settings: Settings): number {
  const tips = settings.list("tip_topics");
  tips.forEach((t, i) => {
    upsertContentItem(db, {
      source_type: "hook",
      source_ref: `tip:${slug(t)}`,
      raw_summary: t,
      anonymised_summary: t,
      facts: { tip_topic: t, kind: /scam|phish|fraud/i.test(t) ? "scam_warning" : "tip" },
      score: 3 + (tips.length - i) * 0.01,
    });
  });
  return tips.length;
}

export interface PhotoInput {
  photoPath: string;
  caption: string;
  ticketNumber?: string;
}

/** A bench photo from the phone upload page. John's caption is anonymised too, in case it names someone. */
export function addPhoto(db: DB, p: PhotoInput): number {
  const id = `upload:${p.photoPath.split("/").pop()}`;
  return upsertContentItem(db, {
    source_type: "photo",
    source_ref: id,
    raw_summary: p.caption,
    anonymised_summary: anonymise(p.caption),
    facts: { ticket_number: p.ticketNumber || null, has_photo: true },
    score: 12,
    photo_path: p.photoPath,
  });
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
