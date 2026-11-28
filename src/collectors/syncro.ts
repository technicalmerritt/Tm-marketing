/**
 * Syncro REST API (https://<subdomain>.syncromsp.com/api/v1), read-only.
 *
 * Field names follow Syncro's public API. They have not been checked against this
 * account's live data yet (the dev container can't reach the REST API), so every read
 * is defensive: missing fields degrade the draft rather than crash the run.
 */
import type { DB } from "../db/index.js";
import { anonymise, type KnownPii } from "../lib/anonymise.js";
import { log } from "../lib/log.js";
import type { Settings } from "../lib/settings.js";
import { upsertContentItem } from "./content.js";

type Json = Record<string, any>;

export class SyncroError extends Error {
  constructor(public status: number) {
    super(`Syncro API returned ${status}`); // never include the body
  }
}

export class SyncroClient {
  constructor(
    private baseUrl: string,
    private apiKey: string,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  static fromSettings(s: Settings): SyncroClient {
    return new SyncroClient(`https://${s.get("syncro_subdomain")}.syncromsp.com/api/v1`, s.get("syncro_api_key"));
  }

  async get(path: string, params: Record<string, string | number> = {}): Promise<Json> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    const res = await this.fetchImpl(url, {
      headers: { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json" },
    });
    if (!res.ok) throw new SyncroError(res.status);
    return (await res.json()) as Json;
  }

  /** Follows Syncro's page/meta.total_pages pagination. */
  async *pages(path: string, key: string, params: Record<string, string | number> = {}, maxPages = 20) {
    for (let page = 1; page <= maxPages; page++) {
      const body = await this.get(path, { ...params, page });
      const items = (body[key] ?? []) as Json[];
      yield* items;
      const total = Number(body.meta?.total_pages ?? 1);
      if (page >= total || items.length === 0) break;
    }
  }

  ticketUrl(id: number | string): string {
    return this.baseUrl.replace(/\/api\/v1$/, "") + `/tickets/${id}`;
  }

  productUrl(id: number | string): string {
    return this.baseUrl.replace(/\/api\/v1$/, "") + `/products/${id}`;
  }
}

// ---------------------------------------------------------------- tickets

/** Every personal value on a ticket's customer/contact records, for the anonymiser. */
export function knownPiiFromTicket(t: Json): KnownPii {
  const people: Json[] = [t.customer, t.contact, ...(Array.isArray(t.customer?.contacts) ? t.customer.contacts : [])].filter(Boolean);
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const names: (string | undefined)[] = [str(t.customer_business_then_name)];
  const companies: (string | undefined)[] = [str(t.customer_business_then_name)];
  const emails: (string | undefined)[] = [];
  const phones: (string | undefined)[] = [];
  const addresses: (string | undefined)[] = [];
  for (const p of people) {
    names.push(str(p.firstname), str(p.lastname), str(p.fullname), str(p.name));
    if (p.firstname && p.lastname) names.push(`${p.firstname} ${p.lastname}`);
    companies.push(str(p.business_name));
    emails.push(str(p.email));
    phones.push(str(p.phone), str(p.mobile));
    addresses.push(str(p.address), str(p.address_2), str(p.city), str(p.zip));
  }
  // If customer_business_then_name is a business, it was added as a "name" too; harmless.
  return { names, companies, emails, phones, addresses };
}

function stripHtml(s: string): string {
  return s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

/** Raw (not anonymised) text describing the job: subject, problem type and the last few comments. */
export function ticketRawSummary(t: Json): string {
  const comments = (Array.isArray(t.comments) ? t.comments : [])
    .filter((c: Json) => typeof c.body === "string" && c.body.trim())
    .slice(-5)
    .map((c: Json) => stripHtml(String(c.body)).slice(0, 400));
  return [
    `Subject: ${t.subject ?? ""}`,
    t.problem_type ? `Problem type: ${t.problem_type}` : "",
    comments.length ? `Notes:\n- ${comments.join("\n- ")}` : "",
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 2500);
}

export function turnaroundDays(t: Json): number | null {
  const start = Date.parse(t.created_at ?? "");
  const end = Date.parse(t.resolved_at ?? t.updated_at ?? "");
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return Math.max(0, Math.round((end - start) / 86_400_000));
}

export async function collectResolvedTickets(db: DB, client: SyncroClient, now = new Date()): Promise<number> {
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  let count = 0;
  for await (const summary of client.pages("/tickets", "tickets", { status: "Resolved", since_updated_at: since })) {
    await collectTicket(db, client, summary);
    count++;
  }
  log.info("syncro.tickets_collected", { count });
  return count;
}

/**
 * Fetches one ticket's detail, anonymises it and stores it. Also used when John ticks
 * "OK to name", so the summary is rebuilt with the business name kept.
 */
export async function collectTicket(db: DB, client: SyncroClient, summary: Json): Promise<void> {
  const existing = db
    .prepare("SELECT ok_to_name FROM content_items WHERE source_type = 'ticket' AND source_ref = ?")
    .get(String(summary.id)) as { ok_to_name: number } | undefined;
  let t: Json = summary;
  try {
    const detail = await client.get(`/tickets/${summary.id}`);
    t = (detail.ticket ?? detail) as Json;
  } catch (e) {
    log.warn("syncro.ticket_detail_failed", { ticket_id: summary.id, status: (e as SyncroError).status });
  }
  const okToName = !!existing?.ok_to_name;
  const raw = ticketRawSummary(t);
  let anon: string | null = null;
  try {
    anon = anonymise(raw, knownPiiFromTicket(t), { okToName });
  } catch {
    log.warn("syncro.ticket_anonymise_failed", { ticket_id: summary.id });
  }
  const days = turnaroundDays(t);
  upsertContentItem(db, {
    source_type: "ticket",
    source_ref: String(t.id ?? summary.id),
    source_url: client.ticketUrl(t.id ?? summary.id),
    raw_summary: raw,
    anonymised_summary: anon,
    facts: {
      problem_type: t.problem_type ?? null,
      turnaround_days: days,
      ok_to_name: okToName,
      business_name: okToName ? (t.customer?.business_name ?? null) : null,
    },
    score: 10 + (days !== null && days <= 2 ? 2 : 0),
  });
}

// ---------------------------------------------------------------- products

export interface ProductChange {
  id: number;
  kind: "new" | "back_in_stock" | "price_drop";
}

/**
 * Snapshots Syncro products and reports what changed since the last run.
 * The first run only builds the snapshot (otherwise every product would look "new").
 */
export async function collectSyncroProducts(db: DB, client: SyncroClient, settings: Settings, now = new Date()): Promise<ProductChange[]> {
  const today = now.toISOString();
  const firstRun = (db.prepare("SELECT COUNT(*) AS n FROM syncro_products").get() as { n: number }).n === 0;
  const changes: ProductChange[] = [];

  for await (const p of client.pages("/products", "products", {}, 50)) {
    const prev = db.prepare("SELECT price_retail, quantity FROM syncro_products WHERE id = ?").get(p.id) as
      | { price_retail: number | null; quantity: number | null }
      | undefined;
    const price = num(p.price_retail);
    const qty = num(p.quantity);
    const disabled = p.disabled ? 1 : 0;
    db.prepare(
      `INSERT INTO syncro_products (id, name, description, category, upc_code, price_retail, quantity, prev_price, prev_quantity, disabled, first_seen, last_seen)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, category = excluded.category,
         upc_code = excluded.upc_code, prev_price = syncro_products.price_retail, prev_quantity = syncro_products.quantity,
         price_retail = excluded.price_retail, quantity = excluded.quantity, disabled = excluded.disabled, last_seen = excluded.last_seen`,
    ).run(p.id, String(p.name ?? ""), str(p.description), str(p.category_path ?? p.product_category), str(p.upc_code), price, qty, disabled, today, today);

    if (firstRun || disabled) continue;
    if (!prev) changes.push({ id: p.id, kind: "new" });
    else if ((prev.quantity ?? 0) <= 0 && (qty ?? 0) > 0) changes.push({ id: p.id, kind: "back_in_stock" });
    else if (prev.price_retail && price && price < prev.price_retail * 0.98) changes.push({ id: p.id, kind: "price_drop" });
  }

  for (const c of changes) {
    const p = db.prepare("SELECT * FROM syncro_products WHERE id = ?").get(c.id) as Json;
    if ((p.quantity ?? 0) <= 0) continue; // only post things you can sell today
    const publicPrice = publicPriceFromRetail(p.price_retail, settings);
    upsertContentItem(db, {
      source_type: "product",
      source_ref: `syncro:${p.id}`,
      source_url: client.productUrl(p.id),
      raw_summary: `${p.name}\n${p.description ?? ""}`.trim(),
      anonymised_summary: `${p.name}. ${stripHtml(p.description ?? "")}`.slice(0, 1200),
      facts: {
        product: p.name,
        category: p.category,
        change: c.kind,
        public_price_inc_vat: publicPrice,
        previous_public_price_inc_vat: c.kind === "price_drop" ? publicPriceFromRetail(p.prev_price, settings) : null,
        in_stock: true,
      },
      score: c.kind === "new" ? 8 : c.kind === "price_drop" ? 8.5 : 7,
    });
  }
  log.info("syncro.products_collected", { changes: changes.length, first_run: firstRun });
  return changes;
}

/** Syncro retail price as a public, VAT-inclusive price string, e.g. "£149.99". */
export function publicPriceFromRetail(retail: number | null | undefined, settings: Settings): string | null {
  if (!retail || retail <= 0) return null;
  const incVat = settings.get("syncro_retail_includes_vat") === "true";
  const vat = settings.number("vat_rate") ?? 20;
  const value = incVat ? retail : retail * (1 + vat / 100);
  return `£${value.toFixed(2)}`;
}

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : (v as number);
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
