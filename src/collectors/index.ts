import type { DB } from "../db/index.js";
import { log } from "../lib/log.js";
import type { Settings } from "../lib/settings.js";
import { collectHooks, collectOffers, collectTips } from "./local.js";
import { collectResolvedTickets, collectSyncroProducts, SyncroClient } from "./syncro.js";
import { collectTarget, TargetClient } from "./target.js";

export interface CollectResult {
  tickets: number;
  syncroProductChanges: number;
  targetChanges: number;
  offers: number;
  hooks: number;
  tips: number;
  warnings: string[];
}

/** Weekly: everything. Each source fails on its own without stopping the others. */
export async function collectAll(db: DB, settings: Settings, now = new Date()): Promise<CollectResult> {
  const r: CollectResult = { tickets: 0, syncroProductChanges: 0, targetChanges: 0, offers: 0, hooks: 0, tips: 0, warnings: [] };

  if (settings.has("syncro_api_key")) {
    const syncro = SyncroClient.fromSettings(settings);
    r.tickets = await guard("Syncro tickets", r, () => collectResolvedTickets(db, syncro, now), 0);
  } else r.warnings.push("Syncro API key not set: no job stories this week.");

  r.syncroProductChanges = await collectProducts(db, settings, now, r);
  r.offers = collectOffers(db);
  r.hooks = collectHooks(db, now);
  r.tips = collectTips(db, settings);
  return r;
}

/** Daily: product snapshots only (Syncro products, then Target, which uses Syncro retail prices). */
export async function collectProducts(db: DB, settings: Settings, now: Date, r?: CollectResult): Promise<number> {
  const result = r ?? ({ warnings: [] } as unknown as CollectResult);
  let n = 0;
  if (settings.has("syncro_api_key")) {
    const syncro = SyncroClient.fromSettings(settings);
    n += await guard("Syncro products", result, async () => (await collectSyncroProducts(db, syncro, settings, now)).length, 0);
  }
  if (settings.has("target_account") && settings.has("target_securitycode")) {
    const target = TargetClient.fromSettings(settings);
    const t = await guard("Target Components", result, async () => (await collectTarget(db, target, settings, now)).length, 0);
    if (r) r.targetChanges = t;
    n += t;
  }
  return n;
}

async function guard<T>(label: string, r: { warnings: string[] }, fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const detail = (e as { status?: number; result?: string }).status ?? (e as { result?: string }).result ?? "error";
    log.error("collector.failed", e, { source: label.replace(/\s+/g, "_") });
    r.warnings.push(`${label} failed (${detail}).`);
    return fallback;
  }
}
