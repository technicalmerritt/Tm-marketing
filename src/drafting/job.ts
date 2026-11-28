import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { DB } from "../db/index.js";
import { renderCard } from "../cards/render.js";
import { log } from "../lib/log.js";
import type { Settings } from "../lib/settings.js";
import { draftPost, instagramBody, type Draft, type DraftInput } from "./draft.js";
import { loadCandidates, selectMix } from "./select.js";

export interface DraftDeps {
  db: DB;
  settings: Settings;
  mediaDir: string;
  /** Injected in tests. */
  draft?: (input: DraftInput) => Promise<Draft>;
  now?: Date;
}

export interface DraftRunResult {
  batch: string;
  drafted: number;
  failed: number;
  skippedNoKey?: boolean;
}

interface ItemRow {
  id: number;
  source_type: string;
  anonymised_summary: string;
  facts_json: string | null;
  photo_path: string | null;
}

export function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** "Mon 10:00" lines -> the next n slots after `from`, in server local time (TZ=Europe/London in Docker). */
export function nextSlots(schedule: string[], from: Date, n: number): Date[] {
  const parsed = schedule
    .map((s) => /^(\w{3})\w*\s+(\d{1,2}):(\d{2})$/i.exec(s.trim()))
    .filter((m): m is RegExpExecArray => !!m && DAYS.includes(m[1].toLowerCase()))
    .map((m) => ({ dow: DAYS.indexOf(m[1].toLowerCase()), h: Number(m[2]), min: Number(m[3]) }));
  if (!parsed.length) return [];
  const out: Date[] = [];
  for (let offset = 0; out.length < n && offset < 60; offset++) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + offset);
    for (const p of parsed.filter((x) => x.dow === day.getDay()).sort((a, b) => a.h * 60 + a.min - (b.h * 60 + b.min))) {
      const slot = new Date(day.getFullYear(), day.getMonth(), day.getDate(), p.h, p.min);
      if (slot > from && out.length < n) out.push(slot);
    }
  }
  return out;
}

function anthropicDraft(settings: Settings): ((input: DraftInput) => Promise<Draft>) | null {
  if (!settings.has("anthropic_api_key")) return null;
  const client = new Anthropic({ apiKey: settings.get("anthropic_api_key") });
  const model = settings.get("anthropic_model") || "claude-opus-5-5";
  return (input) => draftPost(client, model, input);
}

function draftInput(settings: Settings, item: ItemRow): DraftInput {
  return {
    voiceBrief: settings.get("voice_brief"),
    sourceType: item.source_type,
    summary: item.anonymised_summary,
    facts: JSON.parse(item.facts_json ?? "{}"),
    hasPhoto: !!item.photo_path,
    business: { phone: settings.get("business_phone") || undefined, website: settings.get("business_website") || undefined },
  };
}

function cardDetail(settings: Settings): string {
  const phone = settings.get("business_phone");
  return ["Croxley Green", phone ? `Call ${phone}` : null].filter(Boolean).join("  ·  ");
}

async function writeCard(deps: DraftDeps, item: ItemRow, d: Draft, name: string): Promise<string> {
  const dir = path.join(deps.mediaDir, "cards");
  fs.mkdirSync(dir, { recursive: true });
  const logoDir = path.join(deps.mediaDir, "brand");
  const png = await renderCard({
    template: d.card_template,
    headline: d.headline,
    priceOrNumber: d.price_or_number,
    detail: cardDetail(deps.settings),
    photoPath: item.photo_path,
    logoDark: path.join(logoDir, "logo-dark.png"),
    logoLight: path.join(logoDir, "logo-light.png"),
  });
  fs.writeFileSync(path.join(dir, name), png);
  return `/media/cards/${name}`;
}

/** Weekly run (or "Draft now"): pick this week's mix and write drafts for each item. */
export async function runDraftJob(deps: DraftDeps): Promise<DraftRunResult> {
  const now = deps.now ?? new Date();
  const batch = isoWeek(now);
  const draft = deps.draft ?? anthropicDraft(deps.settings);
  if (!draft) return { batch, drafted: 0, failed: 0, skippedNoKey: true };

  const { db, settings } = deps;
  const n = settings.number("posts_per_week") ?? 4;
  const picked = selectMix(loadCandidates(db, now), n);
  const slots = nextSlots(settings.list("posting_schedule"), now, picked.length);
  let drafted = 0;
  let failed = 0;

  for (const [i, c] of picked.entries()) {
    const item = db.prepare("SELECT id, source_type, anonymised_summary, facts_json, photo_path FROM content_items WHERE id = ?").get(c.id) as unknown as ItemRow;
    try {
      const d = await draft(draftInput(settings, item));
      const imageUrl = await writeCard(deps, item, d, `${batch}-${item.id}-${Date.now()}.png`);
      insertPosts(db, item.id, batch, d, imageUrl, slots[i]?.toISOString() ?? null, now);
      drafted++;
    } catch (e) {
      failed++;
      log.error("draft.item_failed", e, { item_id: item.id });
    }
  }
  log.info("draft.run", { batch, drafted, failed, candidates: picked.length });
  return { batch, drafted, failed };
}

function insertPosts(db: DB, itemId: number, batch: string, d: Draft, imageUrl: string, scheduledFor: string | null, now: Date) {
  const expires = new Date(now.getTime() + 7 * 86_400_000).toISOString();
  const flags = JSON.stringify(d.flags);
  const ins = db.prepare(
    `INSERT INTO posts (content_item_id, draft_batch, platform, body, headline, cta, image_url, card_template, flags_json, status, scheduled_for, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
  );
  db.exec("BEGIN");
  try {
    ins.run(itemId, batch, "facebook", d.facebook.trim(), d.headline, null, imageUrl, d.card_template, flags, scheduledFor, expires);
    ins.run(itemId, batch, "instagram", instagramBody(d), d.headline, null, imageUrl, d.card_template, flags, scheduledFor, expires);
    ins.run(itemId, batch, "google", d.google.trim(), d.headline, d.google_cta, imageUrl, d.card_template, flags, scheduledFor, expires);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/**
 * Regenerate one item's drafts with John's note. The old bodies go to post_edits
 * (edited_body null, regen_note set), then the three posts are rewritten in place.
 */
export async function regenerate(deps: DraftDeps, itemId: number, batch: string, note: string): Promise<void> {
  const { db, settings } = deps;
  const draft = deps.draft ?? anthropicDraft(settings);
  if (!draft) throw new Error("Claude API key not set");
  const item = db.prepare("SELECT id, source_type, anonymised_summary, facts_json, photo_path FROM content_items WHERE id = ?").get(itemId) as unknown as ItemRow;
  const posts = db.prepare("SELECT id, platform, body FROM posts WHERE content_item_id = ? AND draft_batch = ? AND status = 'draft'").all(itemId, batch) as {
    id: number; platform: string; body: string;
  }[];
  if (!item || !posts.length) throw new Error("Nothing to regenerate");
  const previous = posts.find((p) => p.platform === "facebook")?.body ?? posts[0].body;
  const d = await draft({ ...draftInput(settings, item), regenerate: { previous, note } });
  const imageUrl = await writeCard(deps, item, d, `${batch}-${item.id}-${Date.now()}.png`);
  const bodies: Record<string, string> = { facebook: d.facebook.trim(), instagram: instagramBody(d), google: d.google.trim() };
  db.exec("BEGIN");
  try {
    for (const p of posts) {
      db.prepare("INSERT INTO post_edits (post_id, original_body, edited_body, regen_note) VALUES (?, ?, NULL, ?)").run(p.id, p.body, note);
      db.prepare("UPDATE posts SET body = ?, headline = ?, cta = ?, image_url = ?, card_template = ?, flags_json = ? WHERE id = ?").run(
        bodies[p.platform], d.headline, p.platform === "google" ? d.google_cta : null, imageUrl, d.card_template, JSON.stringify(d.flags), p.id,
      );
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/** Drafts not approved within 7 days expire. */
export function expireDrafts(db: DB, now = new Date()): number {
  const r = db.prepare("UPDATE posts SET status = 'expired' WHERE status = 'draft' AND expires_at < ?").run(now.toISOString());
  return Number(r.changes);
}
