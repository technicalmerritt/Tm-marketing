import { describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { openDb } from "../src/db/index.js";
import { Settings } from "../src/lib/settings.js";
import { collectResolvedTickets, collectSyncroProducts, knownPiiFromTicket, SyncroClient, turnaroundDays } from "../src/collectors/syncro.js";

const ticket = {
  id: 555,
  number: 1001,
  subject: "Sarah Jones - HP EliteBook won't boot",
  problem_type: "Hardware",
  status: "Resolved",
  created_at: "2026-11-23T09:00:00Z",
  resolved_at: "2026-11-24T15:00:00Z",
  customer_business_then_name: "Sarah Jones",
  customer: { firstname: "Sarah", lastname: "Jones", email: "sarah@example.com", phone: "01923 555666", mobile: "07700 900123", address: "14 Baldwins Lane", city: "Croxley Green", zip: "WD3 3LQ" },
  comments: [
    { body: "Called Sarah on 07700 900123, SSD failed. Password: Tulip22" },
    { body: "<p>Fitted new Samsung SSD, cloned data, Windows boots fine.</p>" },
  ],
};

function fakeSyncro(routes: Record<string, unknown>) {
  const calls: string[] = [];
  const fetchImpl = async (url: URL | string) => {
    const u = new URL(String(url));
    calls.push(u.pathname + u.search);
    const body = routes[u.pathname];
    if (!body) return new Response("nope", { status: 404 });
    return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  };
  return { client: new SyncroClient("https://example.syncromsp.com/api/v1", "KEY", fetchImpl as typeof fetch), calls };
}

describe("Syncro tickets", () => {
  it("pulls resolved tickets from the last 7 days and stores only anonymised text for the AI", async () => {
    const db = openDb(":memory:");
    const { client, calls } = fakeSyncro({
      "/api/v1/tickets": { tickets: [{ id: 555 }], meta: { total_pages: 1 } },
      "/api/v1/tickets/555": { ticket },
    });
    expect(await collectResolvedTickets(db, client, new Date("2026-11-29T20:00:00Z"))).toBe(1);
    expect(calls[0]).toContain("status=Resolved");
    expect(calls[0]).toContain("since_updated_at=2026-11-22");

    const item = db.prepare("SELECT * FROM content_items WHERE source_type = 'ticket'").get() as any;
    expect(item.anonymised_summary).not.toMatch(/sarah|jones|07700|tulip22/i);
    expect(item.anonymised_summary).toMatch(/HP EliteBook/);
    expect(item.anonymised_summary).toMatch(/Samsung SSD/);
    expect(JSON.parse(item.facts_json).turnaround_days).toBe(1);
    expect(item.source_url).toBe("https://example.syncromsp.com/tickets/555");
  });

  it("collects every personal field from the customer record", () => {
    const k = knownPiiFromTicket(ticket);
    expect(k.names).toContain("Sarah Jones");
    expect(k.phones).toContain("07700 900123");
    expect(k.addresses).toContain("WD3 3LQ");
  });

  it("turnaround", () => {
    expect(turnaroundDays(ticket)).toBe(1);
    expect(turnaroundDays({})).toBeNull();
  });
});

describe("Syncro products", () => {
  it("first run only snapshots; later runs report new stock and price drops inc VAT", async () => {
    const db = openDb(":memory:");
    const settings = new Settings(db, crypto.randomBytes(32));
    const products = [{ id: 1, name: "Lenovo ThinkPad T14", price_retail: 500, quantity: 2 }];
    const { client } = fakeSyncro({ "/api/v1/products": { products, meta: { total_pages: 1 } } });
    expect(await collectSyncroProducts(db, client, settings)).toEqual([]);

    products[0].price_retail = 450;
    products.push({ id: 2, name: "Crucial 1TB SSD", price_retail: 60, quantity: 5 });
    const changes = await collectSyncroProducts(db, client, settings);
    expect(changes).toEqual([{ id: 1, kind: "price_drop" }, { id: 2, kind: "new" }]);

    const item = db.prepare("SELECT facts_json FROM content_items WHERE source_ref = 'syncro:1'").get() as any;
    expect(JSON.parse(item.facts_json)).toMatchObject({ public_price_inc_vat: "£540.00", previous_public_price_inc_vat: "£600.00" });
  });
});
