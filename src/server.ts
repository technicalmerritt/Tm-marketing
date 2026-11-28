import path from "node:path";
import { serve } from "@hono/node-server";
import cron from "node-cron";
import { config } from "./config.js";
import { openDb } from "./db/index.js";
import { log } from "./lib/log.js";
import { Settings } from "./lib/settings.js";
import { collectAll, collectProducts } from "./collectors/index.js";
import { expireDrafts, runDraftJob } from "./drafting/job.js";
import { createApp } from "./web/app.js";

const db = openDb(path.join(config.dataDir, "promo.db"));
const settings = new Settings(db, config.masterKey);
const mediaDir = path.join(config.dataDir, "media");
const uploadsDir = path.join(config.dataDir, "uploads");

let running = false;

/** Collect from every source, then draft. One run at a time. */
async function draftRun(trigger: "schedule" | "manual") {
  if (running) return;
  running = true;
  const run = db.prepare("INSERT INTO job_runs (job) VALUES ('draft') RETURNING id").get() as { id: number };
  try {
    const collected = await collectAll(db, settings);
    const drafted = await runDraftJob({ db, settings, mediaDir });
    const summary = drafted.skippedNoKey
      ? "No Claude API key"
      : `${drafted.drafted} drafted, ${drafted.failed} failed, ${collected.tickets} jobs found` + (collected.warnings.length ? ` · ${collected.warnings.join(" ")}` : "");
    db.prepare("UPDATE job_runs SET finished_at = datetime('now'), ok = ?, summary = ? WHERE id = ?").run(drafted.failed ? 0 : 1, summary, run.id);
    log.info("job.draft_done", { trigger, drafted: drafted.drafted, failed: drafted.failed });
  } catch (e) {
    db.prepare("UPDATE job_runs SET finished_at = datetime('now'), ok = 0, summary = 'Run failed: see logs' WHERE id = ?").run(run.id);
    log.error("job.draft_failed", e, { trigger });
  } finally {
    running = false;
  }
}

const tz = { timezone: config.timezone };
cron.schedule("0 20 * * 0", () => void draftRun("schedule"), tz); // Sunday 20:00
cron.schedule("15 6 * * *", () => void collectProducts(db, settings, new Date()).catch((e) => log.error("job.products_failed", e)), tz); // daily stock snapshot
cron.schedule("5 * * * *", () => log.info("job.expired", { count: expireDrafts(db) }), tz); // hourly expiry

const app = createApp({
  db,
  settings,
  masterKey: config.masterKey,
  adminPasswordHash: config.adminPasswordHash,
  mediaDir,
  uploadsDir,
  secureCookies: config.secureCookies,
  startDraftRun: () => {
    if (running) return { started: false };
    void draftRun("manual");
    return { started: true };
  },
});

serve({ fetch: app.fetch, port: config.port }, (info) => log.info("server.listening", { port: info.port }));
