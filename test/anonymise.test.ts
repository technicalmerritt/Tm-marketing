import { describe, expect, it } from "vitest";
import { anonymise, assertClean, AnonymiseError } from "../src/lib/anonymise.js";

describe("anonymise: known values from the Syncro record", () => {
  const known = {
    names: ["Sarah Jones", "Mike Jones"],
    companies: ["Croxley Bakery Ltd"],
    emails: ["sarah.jones@example.com"],
    phones: ["07700 900123", "01923 555666"],
    addresses: ["14 Baldwins Lane", "Croxley Green", "WD3 3LQ"],
  };

  it("removes full names, first names and surnames", () => {
    const out = anonymise("Sarah Jones dropped off the laptop. Sarah said Mike had spilt tea on it. Jones family", known);
    expect(out).not.toMatch(/sarah|jones|mike/i);
    expect(out).toContain("the customer");
    expect(out).toContain("spilt tea");
  });

  it("removes the business name with and without Ltd", () => {
    const out = anonymise("Server for Croxley Bakery Ltd. Croxley Bakery's till PC also slow.", known);
    expect(out).not.toMatch(/bakery/i);
    expect(out).toContain("a local business");
  });

  it("removes known phone numbers in any format", () => {
    for (const t of ["call 07700900123", "call +44 7700 900123", "call 07700-900-123", "ring (01923) 555666", "0044 1923 555 666"]) {
      expect(anonymise(t, known)).not.toMatch(/7700|900123|555666|555 666/);
    }
  });

  it("removes known email and address, keeps place-neutral text", () => {
    const out = anonymise("Collected from 14 Baldwins Lane, Croxley Green WD3 3LQ, invoice to sarah.jones@example.com", known);
    expect(out).not.toMatch(/baldwins|wd3|sarah/i);
    expect(out).toContain("[email removed]");
  });

  it("keeps the business name when OK to name is ticked, but still strips contact details", () => {
    const out = anonymise("Croxley Bakery Ltd server fixed, call Sarah on 07700 900123", known, { okToName: true });
    expect(out).toContain("Croxley Bakery Ltd");
    expect(out).not.toMatch(/sarah|07700/i);
  });
});

describe("anonymise: patterns with no Syncro record", () => {
  it("strips unknown emails, phones, postcodes and URLs", () => {
    const out = anonymise(
      "Customer email bob99@gmail.com, mobile 07911 123456, landline 020 7946 0958, postcode WD3 3XX, see https://example.com/x",
    );
    expect(out).not.toMatch(/bob99|07911|7946|WD3 3XX|example\.com/i);
  });

  it("strips street addresses", () => {
    const out = anonymise("Visit to 22 New Road and later Flat 3, 7 High Street");
    expect(out).not.toMatch(/22 New Road|7 High Street/);
    expect(out).toContain("[address removed]");
  });

  it("strips company names by suffix and titled names", () => {
    const out = anonymise("Mrs Patel from Watford Plumbing Ltd and Dr. Okafor");
    expect(out).not.toMatch(/patel|plumbing|okafor/i);
  });

  it("strips passwords, PINs, serials and IP addresses", () => {
    const out = anonymise("Password: Hunter2! pin is 4821, S/N 5CD1234XYZ, router at 192.168.1.1");
    expect(out).not.toMatch(/hunter2|4821|5CD1234XYZ|192\.168/i);
  });

  it("keeps device models and the fault", () => {
    const text = "HP EliteBook 840 G5 wouldn't boot. Replaced the Samsung 870 EVO 500GB SSD, Windows 11 reinstalled, data intact. Back in 1 day.";
    expect(anonymise(text)).toBe(text);
  });

  it("does not eat RAM sizes, prices or model numbers as phone numbers", () => {
    const text = "Upgraded to 32 GB RAM, Lenovo ThinkPad T14 Gen 3, quoted £149";
    expect(anonymise(text)).toBe(text);
  });

  it("collapses repeated placeholders", () => {
    const out = anonymise("Sarah Jones Sarah", { names: ["Sarah Jones"] });
    expect(out).toBe("the customer");
  });
});

describe("assertClean", () => {
  it("throws if a known value is still present", () => {
    expect(() => assertClean("thanks Sarah", { names: ["Sarah Jones"] })).toThrow(AnonymiseError);
  });

  it("passes clean text", () => {
    expect(() => assertClean("thanks the customer", { names: ["Sarah Jones"] })).not.toThrow();
  });

  it("ignores tiny or generic name parts", () => {
    expect(() => assertClean("the office PC", { names: ["Office"] })).not.toThrow();
  });
});
