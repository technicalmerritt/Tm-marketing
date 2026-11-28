import { describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { decrypt, encrypt, hashPassword, verifyPassword } from "../src/lib/crypto.js";
import { openDb } from "../src/db/index.js";
import { Settings } from "../src/lib/settings.js";

describe("crypto", () => {
  it("round-trips encryption and rejects the wrong key", () => {
    const k = crypto.randomBytes(32);
    const blob = encrypt("sk-ant-secret", k);
    expect(blob).not.toContain("secret");
    expect(decrypt(blob, k)).toBe("sk-ant-secret");
    expect(() => decrypt(blob, crypto.randomBytes(32))).toThrow();
  });

  it("hashes passwords without $ (safe in docker-compose)", () => {
    const h = hashPassword("correct horse battery");
    expect(h).not.toContain("$");
    expect(verifyPassword("correct horse battery", h)).toBe(true);
    expect(verifyPassword("wrong", h)).toBe(false);
  });

  it("stores API keys encrypted in settings", () => {
    const db = openDb(":memory:");
    const s = new Settings(db, crypto.randomBytes(32));
    s.set("anthropic_api_key", "sk-ant-123");
    const row = db.prepare("SELECT value, encrypted FROM settings WHERE key = 'anthropic_api_key'").get() as any;
    expect(row.encrypted).toBe(1);
    expect(row.value).not.toContain("sk-ant");
    expect(s.get("anthropic_api_key")).toBe("sk-ant-123");
  });
});
