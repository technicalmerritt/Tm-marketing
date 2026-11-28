import { beforeEach, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb, type DB } from "../src/db/index.js";
import { Settings } from "../src/lib/settings.js";
import { upsertContentItem } from "../src/collectors/content.js";
import { collectOffers, collectTips } from "../src/collectors/local.js";
import { expireDrafts, isoWeek, nextSlots, regenerate, runDraftJob } from "../src/drafting/job.js";
import type { Draft, DraftInput } from "../src/drafting/draft.js";

const fakeDraft = (seen: DraftInput[]) => async (input: DraftInput): Promise<Draft> => {
  seen.push(input);
  return {
    headline: "Laptop back in a day",
    price_or_number: null,
    facebook: input.regenerate ? "Shorter version." : "A laptop came in that wouldn't boot.",
    instagram_caption: "Back up and running.",
    instagram_tags: ["CroxleyGreen", "LaptopRepair", "Rickmansworth"],
    google: "Laptop repairs in Croxley Green.",
    google_cta: "LEARN_MORE",
    card_template: "navy",
    flags: [],
  };
};

let db: DB;
let settings: Settings;
let mediaDir: string;

beforeEach(() => {
  db = openDb(":memory:");
  settings = new Settings(db, crypto.randomBytes(32));
  settings.set("posting_schedule", "Mon 10:00\nWed 12:30\nFri 16:00\nSat 10:00");
  mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), "promo-media-"));
  collectOffers(db);
  collectTips(db, settings);
});

function addTicket(ref: string, raw: string, anon: string) {
  return upsertContentItem(db, { source_type: "ticket", source_ref: ref, raw_summary: raw, anonymised_summary: anon, facts: { turnaround_days: 1 }, score: 10 });
}

describe("runDraftJob", () => {
  it("drafts a mixed week, three platform posts per item, and never sends raw text", async () => {
    addTicket("1", "Sarah Jones, 07700 900123: HP laptop no boot", "the customer: HP laptop no boot");
    const seen: DraftInput[] = [];
    const now = new Date("2026-11-29T20:00:00");
    const r = await runDraftJob({ db, settings, mediaDir, draft: fakeDraft(seen), now });

    // Ticket + offer (seeded) + hook/tip: the default 4-post week.
    expect(r.drafted).toBe(4);
    const posts = db.prepare("SELECT * FROM posts").all() as any[];
    expect(posts).toHaveLength(12);
    expect(new Set(posts.map((p) => p.platform))).toEqual(new Set(["facebook", "instagram", "google"]));
    expect(posts.every((p) => p.status === "draft" && p.draft_batch === isoWeek(now))).toBe(true);
    expect(posts.find((p) => p.platform === "instagram").body).toContain("#CroxleyGreen");
    expect(fs.readdirSync(path.join(mediaDir, "cards")).length).toBe(4);

    const sent = JSON.stringify(seen);
    expect(sent).not.toContain("Sarah");
    expect(sent).not.toContain("07700");
  }, 60_000);

  it("does not draft the same job twice", async () => {
    addTicket("1", "raw", "the customer: HP laptop no boot");
    const now = new Date("2026-11-29T20:00:00");
    await runDraftJob({ db, settings, mediaDir, draft: fakeDraft([]), now });
    const seen: DraftInput[] = [];
    await runDraftJob({ db, settings, mediaDir, draft: fakeDraft(seen), now: new Date("2026-12-06T20:00:00") });
    expect(seen.some((s) => s.sourceType === "ticket")).toBe(false);
  }, 60_000);

  it("skips items whose anonymisation failed", async () => {
    upsertContentItem(db, { source_type: "ticket", source_ref: "9", raw_summary: "raw", anonymised_summary: null, score: 99 });
    const seen: DraftInput[] = [];
    await runDraftJob({ db, settings, mediaDir, draft: fakeDraft(seen), now: new Date("2026-11-29T20:00:00") });
    expect(seen.some((s) => s.sourceType === "ticket")).toBe(false);
  }, 60_000);

  it("does nothing without a Claude API key", async () => {
    const r = await runDraftJob({ db, settings, mediaDir, now: new Date() });
    expect(r.skippedNoKey).toBe(true);
  });
});

describe("regenerate and expiry", () => {
  it("saves the old body to post_edits with the note", async () => {
    const id = addTicket("1", "raw", "the customer: HP laptop no boot");
    const now = new Date("2026-11-29T20:00:00");
    await runDraftJob({ db, settings, mediaDir, draft: fakeDraft([]), now });
    await regenerate({ db, settings, mediaDir, draft: fakeDraft([]) }, id, isoWeek(now), "shorter");
    const edits = db.prepare("SELECT * FROM post_edits").all() as any[];
    expect(edits).toHaveLength(3);
    expect(edits[0].regen_note).toBe("shorter");
    expect((db.prepare("SELECT body FROM posts WHERE content_item_id = ? AND platform = 'facebook'").get(id) as any).body).toBe("Shorter version.");
  }, 60_000);

  it("expires drafts after 7 days", async () => {
    addTicket("1", "raw", "the customer: HP laptop no boot");
    await runDraftJob({ db, settings, mediaDir, draft: fakeDraft([]), now: new Date("2026-11-29T20:00:00") });
    expect(expireDrafts(db, new Date("2026-12-05T20:00:00"))).toBe(0);
    expect(expireDrafts(db, new Date("2026-12-07T20:00:01"))).toBe(12);
  }, 60_000);
});

describe("scheduling helpers", () => {
  it("isoWeek", () => {
    expect(isoWeek(new Date("2026-11-29T12:00:00"))).toBe("2026-W48");
    expect(isoWeek(new Date("2027-01-01T12:00:00"))).toBe("2026-W53");
  });

  it("nextSlots walks the posting schedule from Sunday night", () => {
    const slots = nextSlots(["Mon 10:00", "Wed 12:30", "Fri 16:00"], new Date("2026-11-29T20:00:00"), 4);
    expect(slots.map((d) => `${d.getDay()} ${d.getHours()}:${d.getMinutes()}`)).toEqual(["1 10:0", "3 12:30", "5 16:0", "1 10:0"]);
  });
});
