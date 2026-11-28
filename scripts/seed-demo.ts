/**
 * Fills a local data directory with sample drafts so the UI can be tried without any API keys.
 * Usage: DATA_DIR=./data-demo PROMO_MASTER_KEY=... npx tsx scripts/seed-demo.ts
 */
import path from "node:path";
import { config } from "../src/config.js";
import { openDb } from "../src/db/index.js";
import { Settings } from "../src/lib/settings.js";
import { upsertContentItem } from "../src/collectors/content.js";
import { collectOffers, collectTips } from "../src/collectors/local.js";
import { runDraftJob } from "../src/drafting/job.js";
import type { Draft, DraftInput } from "../src/drafting/draft.js";

const db = openDb(path.join(config.dataDir, "promo.db"));
const settings = new Settings(db, config.masterKey);
upsertContentItem(db, {
  source_type: "ticket", source_ref: "demo-1", source_url: "https://example.syncromsp.com/tickets/1",
  raw_summary: "demo", anonymised_summary: "HP EliteBook wouldn't boot. SSD failed. New SSD fitted, data cloned across, back with its owner next day.",
  facts: { problem_type: "Hardware", turnaround_days: 1 }, score: 12,
});
collectOffers(db);
collectTips(db, settings);

const samples: Record<string, Partial<Draft>> = {
  ticket: {
    headline: "Dead laptop, back next day",
    facebook: "A laptop came in on Monday that wouldn't boot at all. The SSD inside had failed. We fitted a new one, copied everything across from the old drive, and it was back with its owner on Tuesday with every file where it should be.\n\nIf yours has gone quiet, bring it in. Most of the time it's one part, not a new laptop.",
    instagram_caption: "Wouldn't boot Monday. New SSD, data cloned across, back with its owner Tuesday.",
    google: "Laptop not booting? Often it's just the SSD. Repaired and returned next day, data intact.",
    flags: ["Check: was it definitely next day?"],
  },
  offer: { headline: "Wipe it properly first", price_or_number: null, card_template: "navy", facebook: "Getting rid of an old PC or laptop? Deleting files isn't enough. We wipe drives properly and give you a certificate for your records, so your data doesn't go with it.", instagram_caption: "Old PC going? Certified data wiping, done here in Croxley Green.", google: "Certified data erasure for old PCs and laptops. Certificate included." },
  hook: { headline: "That call isn't Microsoft", card_template: "light", facebook: "If someone rings saying they're from Microsoft and your computer has a virus, hang up. Microsoft doesn't call people. Don't let them on to your computer, and if you already have, bring it in and we'll check it over.", instagram_caption: "Microsoft won't ring you about a virus. Hang up.", google: "Had a scam call about your computer? We can check it over." },
};
const fake = async (input: DraftInput): Promise<Draft> => ({
  headline: "Sample", price_or_number: null, facebook: "", instagram_caption: "", instagram_tags: ["CroxleyGreen", "Rickmansworth", "ComputerRepair"],
  google: "", google_cta: "LEARN_MORE", card_template: "navy", flags: [], ...(samples[input.sourceType] ?? samples.hook),
} as Draft);

const r = await runDraftJob({ db, settings, mediaDir: path.join(config.dataDir, "media"), draft: fake });
console.log(`Seeded ${r.drafted} demo drafts in ${config.dataDir}`);
