/**
 * Logging rule: ids, counts, statuses and durations only. Never summaries, post bodies,
 * customer fields or API response bodies. Values are restricted to numbers, booleans and
 * short identifier-like strings so free text can't slip in by accident.
 */
type Safe = number | boolean | null | undefined | string;

const SAFE_STRING = /^[A-Za-z0-9_.:\-\/]{0,64}$/;

function clean(fields: Record<string, Safe>): Record<string, Safe> {
  const out: Record<string, Safe> = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = typeof v === "string" && !SAFE_STRING.test(v) ? "[redacted]" : v;
  }
  return out;
}

export const log = {
  info(event: string, fields: Record<string, Safe> = {}) {
    console.log(JSON.stringify({ t: new Date().toISOString(), level: "info", event, ...clean(fields) }));
  },
  warn(event: string, fields: Record<string, Safe> = {}) {
    console.warn(JSON.stringify({ t: new Date().toISOString(), level: "warn", event, ...clean(fields) }));
  },
  /** Logs the error class and an optional HTTP status, never the message (it can echo customer data). */
  error(event: string, err: unknown, fields: Record<string, Safe> = {}) {
    const name = err instanceof Error ? err.constructor.name : typeof err;
    const status = (err as { status?: number })?.status;
    console.error(JSON.stringify({ t: new Date().toISOString(), level: "error", event, error: name, status, ...clean(fields) }));
  },
};
