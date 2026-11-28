import { describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import { openDb } from "../src/db/index.js";
import { Settings } from "../src/lib/settings.js";
import { buildRequest, collectTarget, diffProduct, parseResponse, TargetClient, TargetError, targetPublicPrice } from "../src/collectors/target.js";

const fixture = (f: string) => fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");

describe("Target XML", () => {
  it("builds a lower-case tcrequest and escapes values", () => {
    const xml = buildRequest("XYZ01234", "12&3", "STOCKSEARCH", { search: "core i9 <x>" });
    expect(xml.split("\n")[0]).toBe('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain("<tcrequest>");
    expect(xml).toContain("<securitycode>12&amp;3</securitycode>");
    expect(xml).toContain("<action>STOCKSEARCH</action>");
    expect(xml).toContain("<search>core i9 &lt;x&gt;</search>");
    expect(xml.trim().endsWith("</tcrequest>")).toBe(true);
  });

  it("parses STOCKCHECKALL from the manual's example", () => {
    const r = parseResponse(fixture("target-stockcheckall.xml"));
    expect(r.result).toBe("OK");
    expect(r.products).toHaveLength(2);
    expect(r.products[0]).toMatchObject({ stockcode: "AVAVE-GC551", manupartcode: "61GC5510A0AP", stock: 39, price: 96.42 });
  });

  it("parses a single-product STOCKSEARCH with full detail", () => {
    const r = parseResponse(fixture("target-stocksearch.xml"));
    expect(r.products[0]).toMatchObject({ manufacturer: "Intel", category: "PRIN", ean: "5032037141327", stock: 12 });
    expect(r.products[0].largeimageurl).toContain("pictureserver.co.uk");
  });

  it("surfaces error results without the body", async () => {
    const client = new TargetClient("A", "B", async () => new Response("<response><result>INVALID SECURITY CODE</result></response>"));
    await expect(client.stockCheckAll()).rejects.toThrow(TargetError);
  });

  it("diffs new, back in stock and cost drops", () => {
    const p = { stockcode: "X", stock: 5, price: 90 };
    expect(diffProduct(undefined, p, 5)).toBe("new");
    expect(diffProduct({ stock: 0, cost_ex_vat: 90 }, p, 5)).toBe("back_in_stock");
    expect(diffProduct({ stock: 5, cost_ex_vat: 100 }, p, 5)).toBe("cost_drop");
    expect(diffProduct({ stock: 5, cost_ex_vat: 92 }, p, 5)).toBeNull();
  });
});

describe("collectTarget", () => {
  function setup() {
    const db = openDb(":memory:");
    const settings = new Settings(db, crypto.randomBytes(32));
    settings.set("target_watch_categories", "PRIN");
    let call = 0;
    const responses = [fixture("target-stockcheckall.xml"), fixture("target-stockcheckall.xml").replace("<stock>0</stock>", "<stock>12</stock>")];
    const fetchImpl = async (_url: unknown, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      if (body.includes("STOCKCHECKALL")) return new Response(responses[Math.min(call++, 1)]);
      if (body.includes("STOCKCAT") || body.includes("STOCKSEARCH")) return new Response(fixture("target-stocksearch.xml"));
      throw new Error("ORDER or other write actions must never be sent: " + body);
    };
    return { db, settings, client: new TargetClient("A", "B", fetchImpl as typeof fetch) };
  }

  it("builds a snapshot on the first run, then posts only priced, watched changes", async () => {
    const { db, settings, client } = setup();
    expect(await collectTarget(db, client, settings)).toEqual([]);

    // Back in stock, but no Syncro retail price and no markup rule: no content item.
    await collectTarget(db, client, settings);
    expect((db.prepare("SELECT COUNT(*) AS n FROM content_items").get() as any).n).toBe(0);

    // Matching Syncro product by EAN gives a public price.
    db.prepare("INSERT INTO syncro_products (id, name, upc_code, price_retail, quantity, first_seen, last_seen) VALUES (1, 'Intel i9 9900K', '5032037141327', 449, 1, 'x', 'x')").run();
    db.prepare("UPDATE target_products SET stock = 0 WHERE stockcode = 'PRINT-I9-9900K'").run();
    await collectTarget(db, client, settings);
    const item = db.prepare("SELECT * FROM content_items WHERE source_ref = 'target:PRINT-I9-9900K'").get() as any;
    expect(item).toBeTruthy();
    const facts = JSON.parse(item.facts_json);
    expect(facts.public_price_inc_vat).toBe("£538.80");
  });

  it("never puts the trade cost into a content item", async () => {
    const { db, settings, client } = setup();
    settings.set("target_markup_percent", "20");
    await collectTarget(db, client, settings);
    db.prepare("UPDATE target_products SET stock = 0").run();
    await collectTarget(db, client, settings);
    const all = JSON.stringify(db.prepare("SELECT raw_summary, anonymised_summary, facts_json FROM content_items").all());
    expect(all).not.toMatch(/\b389\b|\b379\b|96\.42/);
    expect(all).toContain("£560.16"); // snapshot cost 389 * 1.2 markup * 1.2 VAT
  });

  it("returns null for the public price when nothing is known", () => {
    const db = openDb(":memory:");
    const settings = new Settings(db, crypto.randomBytes(32));
    expect(targetPublicPrice(db, { stockcode: "X", cost_ex_vat: 100 }, settings)).toBeNull();
  });
});
