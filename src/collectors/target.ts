/**
 * Target Components XML Services (manual v3.04, October 2023). Read-only.
 *
 * POST https://xml.targetcomponents.co.uk/tcxmlv3.asp with
 *   <tcrequest><account/><securitycode/><action/>...</tcrequest>
 *
 * Only STOCKCHECKALL, STOCKSEARCH, STOCKCAT, CATEGORIES and BRANDS are used.
 * ORDER and ORDERSTATUS are deliberately not implemented.
 *
 * <price> is the customer's TRADE COST ex VAT. It is stored as cost_ex_vat and never
 * written into a content item, a prompt, a post or a slide.
 */
import { XMLParser } from "fast-xml-parser";
import type { DB } from "../db/index.js";
import { log } from "../lib/log.js";
import type { Settings } from "../lib/settings.js";
import { publicPriceFromRetail } from "./syncro.js";
import { upsertContentItem } from "./content.js";

export const TARGET_URL = "https://xml.targetcomponents.co.uk/tcxmlv3.asp";

type ReadAction = "STOCKCHECKALL" | "STOCKSEARCH" | "STOCKCAT" | "STOCKBRAND" | "CATEGORIES" | "BRANDS" | "STOCKCHECK";

export interface TargetProduct {
  stockcode: string;
  manupartcode?: string;
  description?: string;
  extendeddescription?: string;
  overview?: string;
  imageurl?: string;
  largeimageurl?: string;
  manufacturer?: string;
  weight?: number;
  stock: number;
  price: number; // trade cost ex VAT
  category?: string;
  ean?: string;
  warrantydescription?: string;
}

export class TargetError extends Error {
  constructor(public result: string) {
    super(`Target XML returned ${result}`);
  }
}

const parser = new XMLParser({
  ignoreAttributes: true,
  parseTagValue: false, // keep codes like "0012" as strings; convert numbers ourselves
  trimValues: true,
  isArray: (name) => ["product", "category", "brand", "areacode"].includes(name),
});

const xmlEscape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

export function buildRequest(account: string, securitycode: string, action: ReadAction, extra: Record<string, string | string[]> = {}): string {
  const lines = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<tcrequest>`,
    `<account>${xmlEscape(account)}</account>`,
    `<securitycode>${xmlEscape(securitycode)}</securitycode>`,
    `<action>${action}</action>`,
  ];
  for (const [tag, value] of Object.entries(extra)) {
    for (const v of Array.isArray(value) ? value : [value]) lines.push(`<${tag}>${xmlEscape(v)}</${tag}>`);
  }
  lines.push(`</tcrequest>`);
  return lines.join("\n");
}

export function parseResponse(xml: string): { result: string; products: TargetProduct[]; categories: { code: string; description: string }[]; brands: string[] } {
  const doc = parser.parse(xml);
  const r = doc.response ?? {};
  const result = String(r.result ?? "UNKNOWN ERROR").trim();
  const products: TargetProduct[] = (r.product ?? []).map((p: Record<string, string>) => ({
    stockcode: String(p.stockcode ?? "").trim(),
    manupartcode: opt(p.manupartcode),
    description: opt(p.description),
    extendeddescription: opt(p.extendeddescription),
    overview: opt(p.overview),
    imageurl: opt(p.imageurl),
    largeimageurl: opt(p.largeimageurl),
    manufacturer: opt(p.manufacturer),
    weight: toNum(p.weight) ?? undefined,
    stock: toNum(p.stock) ?? 0,
    price: toNum(p.price) ?? 0,
    category: opt(p.category),
    ean: opt(p.ean),
    warrantydescription: opt(p.warrantydescription),
  }));
  const categories = (r.category ?? []).map((c: Record<string, string>) => ({ code: String(c.code ?? ""), description: String(c.description ?? "") }));
  const brands = (r.brand ?? []).map((b: Record<string, string>) => String(b.name ?? "")).filter(Boolean);
  return { result, products: products.filter((p) => p.stockcode), categories, brands };
}

const opt = (v: unknown) => (v === undefined || v === null || String(v).trim() === "" ? undefined : String(v).trim());
const toNum = (v: unknown): number | null => {
  if (v === undefined || v === null || String(v).trim() === "") return null;
  const n = Number(String(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
};

export class TargetClient {
  constructor(
    private account: string,
    private securitycode: string,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  static fromSettings(s: Settings): TargetClient {
    return new TargetClient(s.get("target_account"), s.get("target_securitycode"));
  }

  async call(action: ReadAction, extra: Record<string, string | string[]> = {}) {
    const res = await this.fetchImpl(TARGET_URL, {
      method: "POST",
      headers: { "Content-Type": "text/xml; charset=utf-8" },
      body: buildRequest(this.account, this.securitycode, action, extra),
    });
    if (!res.ok) throw new TargetError(`HTTP ${res.status}`);
    const parsed = parseResponse(await res.text());
    if (parsed.result !== "OK") throw new TargetError(parsed.result);
    return parsed;
  }

  stockCheckAll() { return this.call("STOCKCHECKALL"); }
  search(term: string) { return this.call("STOCKSEARCH", { search: term }); }
  category(code: string) { return this.call("STOCKCAT", { category: code }); }
  brand(name: string) { return this.call("STOCKBRAND", { brand: name }); }
  categories() { return this.call("CATEGORIES"); }
  brands() { return this.call("BRANDS"); }
}

export interface TargetChange {
  stockcode: string;
  kind: "new" | "back_in_stock" | "cost_drop";
}

/** Pure diff, so it can be tested without a database. */
export function diffProduct(
  prev: { stock: number | null; cost_ex_vat: number | null } | undefined,
  next: TargetProduct,
  costDropPercent: number,
): TargetChange["kind"] | null {
  if (!prev) return "new";
  if ((prev.stock ?? 0) <= 0 && next.stock > 0) return "back_in_stock";
  if (prev.cost_ex_vat && next.price > 0 && next.price <= prev.cost_ex_vat * (1 - costDropPercent / 100)) return "cost_drop";
  return null;
}

/**
 * Daily run: snapshot every product, diff against yesterday, enrich the changed ones in the
 * watch list, then turn the ones with a known public price into content items.
 */
export async function collectTarget(db: DB, client: TargetClient, settings: Settings, now = new Date()): Promise<TargetChange[]> {
  const today = now.toISOString();
  const costDrop = settings.number("target_cost_drop_percent") ?? 5;
  const firstRun = (db.prepare("SELECT COUNT(*) AS n FROM target_products").get() as { n: number }).n === 0;
  const { products } = await client.stockCheckAll();
  const changes: TargetChange[] = [];

  const select = db.prepare("SELECT stock, cost_ex_vat FROM target_products WHERE stockcode = ?");
  const upsert = db.prepare(
    `INSERT INTO target_products (stockcode, manupartcode, stock, cost_ex_vat, prev_stock, prev_cost, first_seen, last_seen)
     VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)
     ON CONFLICT(stockcode) DO UPDATE SET manupartcode = excluded.manupartcode,
       prev_stock = target_products.stock, prev_cost = target_products.cost_ex_vat,
       stock = excluded.stock, cost_ex_vat = excluded.cost_ex_vat, last_seen = excluded.last_seen`,
  );
  db.exec("BEGIN");
  try {
    for (const p of products) {
      const prev = select.get(p.stockcode) as { stock: number | null; cost_ex_vat: number | null } | undefined;
      upsert.run(p.stockcode, p.manupartcode ?? null, p.stock, p.price, today, today);
      if (firstRun) continue;
      const kind = diffProduct(prev, p, costDrop);
      if (kind && p.stock > 0) changes.push({ stockcode: p.stockcode, kind });
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }

  // Watched categories come back with full data in one call each.
  const watchCats = new Set(settings.list("target_watch_categories").map((c) => c.toUpperCase()));
  const watchBrands = new Set(settings.list("target_watch_brands").map((b) => b.toLowerCase()));
  for (const cat of watchCats) {
    try {
      const { products: full } = await client.category(cat);
      for (const p of full) saveDetail(db, p, today);
    } catch (e) {
      log.warn("target.category_failed", { category: cat, result: (e as TargetError).result });
    }
  }

  let created = 0;
  for (const c of changes.slice(0, 200)) {
    let detail = db.prepare("SELECT * FROM target_products WHERE stockcode = ?").get(c.stockcode) as Record<string, any>;
    if (!detail.description) {
      if (watchCats.size === 0 && watchBrands.size === 0) continue; // nothing to watch: don't hammer STOCKSEARCH
      try {
        const { products: hits } = await client.search(c.stockcode);
        const exact = hits.find((h) => h.stockcode === c.stockcode);
        if (exact) saveDetail(db, exact, today);
      } catch (e) {
        log.warn("target.search_failed", { result: (e as TargetError).result });
      }
      detail = db.prepare("SELECT * FROM target_products WHERE stockcode = ?").get(c.stockcode) as Record<string, any>;
    }
    const watched =
      (detail.category && watchCats.has(String(detail.category).toUpperCase())) ||
      (detail.manufacturer && watchBrands.has(String(detail.manufacturer).toLowerCase()));
    if (!watched || !detail.description) continue;

    const publicPrice = targetPublicPrice(db, detail, settings);
    if (!publicPrice) continue; // no retail price known: never guess from trade cost alone
    upsertContentItem(db, {
      source_type: "product",
      source_ref: `target:${c.stockcode}`,
      source_url: null,
      raw_summary: `${detail.description} (${detail.manufacturer ?? ""} ${detail.manupartcode ?? ""})`,
      anonymised_summary: `${detail.description}. Manufacturer: ${detail.manufacturer ?? "unknown"}.`,
      facts: {
        product: detail.description,
        manufacturer: detail.manufacturer,
        change: c.kind === "cost_drop" ? "price_drop" : c.kind,
        public_price_inc_vat: publicPrice,
        in_stock: true,
        supplier_stock: true, // in stock at the supplier, ready to order in
      },
      score: c.kind === "new" ? 7.5 : 7,
      photo_path: null,
    });
    created++;
  }
  log.info("target.collected", { products: products.length, changes: changes.length, created, first_run: firstRun });
  return changes;
}

function saveDetail(db: DB, p: TargetProduct, today: string) {
  db.prepare(
    `INSERT INTO target_products (stockcode, manupartcode, description, manufacturer, category, ean, image_url, stock, cost_ex_vat, first_seen, last_seen, enriched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(stockcode) DO UPDATE SET description = excluded.description, manufacturer = excluded.manufacturer,
       category = excluded.category, ean = excluded.ean, image_url = excluded.image_url, enriched_at = excluded.enriched_at`,
  ).run(
    p.stockcode, p.manupartcode ?? null, p.description ?? null, p.manufacturer ?? null, p.category ?? null,
    p.ean ?? null, p.largeimageurl ?? p.imageurl ?? null, p.stock, p.price, today, today, today,
  );
}

/**
 * Public price for a Target item: the matching Syncro product's retail price (by EAN/UPC or
 * part code in the name), else the markup rule if one is set. Returns null if neither.
 */
export function targetPublicPrice(db: DB, t: Record<string, any>, settings: Settings): string | null {
  const match = db
    .prepare(
      `SELECT price_retail FROM syncro_products
       WHERE disabled = 0 AND price_retail > 0 AND (
         (upc_code IS NOT NULL AND upc_code = ?) OR
         (? IS NOT NULL AND (instr(lower(name), lower(?)) > 0 OR instr(lower(coalesce(description,'')), lower(?)) > 0)) OR
         instr(lower(name), lower(?)) > 0
       ) LIMIT 1`,
    )
    .get(t.ean ?? null, t.manupartcode ?? null, t.manupartcode ?? "", t.manupartcode ?? "", t.stockcode) as
    | { price_retail: number }
    | undefined;
  if (match) return publicPriceFromRetail(match.price_retail, settings);
  const markup = settings.number("target_markup_percent");
  if (markup !== null && markup > 0 && t.cost_ex_vat > 0) {
    const vat = settings.number("vat_rate") ?? 20;
    return `£${(t.cost_ex_vat * (1 + markup / 100) * (1 + vat / 100)).toFixed(2)}`;
  }
  return null;
}
