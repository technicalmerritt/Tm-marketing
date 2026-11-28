import path from "node:path";

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === "") throw new Error(`Missing required environment variable ${name}`);
  return v;
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  dataDir: path.resolve(process.env.DATA_DIR ?? "./data"),
  timezone: process.env.TZ_NAME ?? "Europe/London",
  /** 32-byte key, base64. Encrypts API keys in `settings` and signs the session cookie. */
  get masterKey(): Buffer {
    const key = Buffer.from(env("PROMO_MASTER_KEY"), "base64");
    if (key.length !== 32) throw new Error("PROMO_MASTER_KEY must be 32 bytes, base64-encoded (npm run gen-key)");
    return key;
  },
  /** scrypt hash from `npm run hash-password`. */
  get adminPasswordHash(): string {
    return env("ADMIN_PASSWORD_HASH");
  },
  /** Set to "false" only for local http testing. */
  secureCookies: process.env.SECURE_COOKIES !== "false",
};
