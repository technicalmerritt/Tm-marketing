/**
 * Strips personal data from job text before it goes anywhere near the AI.
 *
 * Two passes:
 *  1. Known values: every name, company, email, phone and address field pulled from the
 *     Syncro customer and contact records is removed wherever it appears.
 *  2. Patterns: anything that still looks like an email, UK phone number, postcode, street
 *     address, company name, titled name ("Mrs Patel"), URL, IP address, serial number or
 *     password is removed.
 *
 * Device models and faults are kept ("HP EliteBook 840 G5 wouldn't boot").
 * With okToName, the business name is kept; contact details are still stripped.
 *
 * After both passes, assertClean() re-checks that no known value survived. If one did,
 * anonymise() throws and the item is never drafted.
 */

export interface KnownPii {
  /** People: customer first/last/full names, contact names, the tech's name if wanted. */
  names?: (string | null | undefined)[];
  /** Business names. Kept only when okToName is true. */
  companies?: (string | null | undefined)[];
  emails?: (string | null | undefined)[];
  phones?: (string | null | undefined)[];
  /** Address lines, towns and postcodes from the customer record. */
  addresses?: (string | null | undefined)[];
}

export interface AnonymiseOptions {
  okToName?: boolean;
}

export class AnonymiseError extends Error {}

const PLACEHOLDER = {
  person: "the customer",
  company: "a local business",
  email: "[email removed]",
  phone: "[phone removed]",
  address: "[address removed]",
  postcode: "[postcode removed]",
  url: "[link removed]",
  ip: "[IP removed]",
  serial: "[serial removed]",
  secret: "[password removed]",
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const clean = (xs: (string | null | undefined)[] | undefined) =>
  (xs ?? []).map((x) => (x ?? "").trim()).filter((x) => x.length >= 2);

/** Digits only, for matching phone numbers however they were typed. */
const digits = (s: string) => s.replace(/\D/g, "");

/** Very short or very common words are not used as standalone name matches. */
const NAME_STOPWORDS = new Set([
  "the", "and", "mr", "mrs", "ms", "miss", "dr", "ltd", "limited", "llp", "plc", "co", "uk",
  "home", "office", "shop", "unknown", "customer", "n/a", "na", "none",
]);

function replaceTerm(text: string, term: string, replacement: string): string {
  // Word-boundary match that also works for terms with punctuation (e.g. "O'Brien", "A & B Ltd").
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escape(term)}(?![\\p{L}\\p{N}])`, "giu");
  return text.replace(re, replacement);
}

/** Names: the full name first, then each part of it (so "Sarah" alone is caught too). */
function nameTerms(names: string[]): string[] {
  const terms = new Set<string>();
  for (const n of names) {
    if (!NAME_STOPWORDS.has(n.toLowerCase())) terms.add(n);
    for (const part of n.split(/\s+/)) {
      const p = part.replace(/[^\p{L}'\-]/gu, "");
      if (p.length >= 3 && !NAME_STOPWORDS.has(p.toLowerCase())) terms.add(p);
    }
  }
  return [...terms].sort((a, b) => b.length - a.length);
}

/** Company names: as given, and without a trailing Ltd/Limited/LLP/plc. */
function companyTerms(companies: string[]): string[] {
  const terms = new Set<string>();
  for (const c of companies) {
    if (!NAME_STOPWORDS.has(c.toLowerCase())) terms.add(c);
    const bare = c.replace(/[\s,.]*(ltd|limited|llp|plc|& co|and co)\.?$/i, "").trim();
    if (bare.length >= 3 && !NAME_STOPWORDS.has(bare.toLowerCase())) terms.add(bare);
  }
  return [...terms].sort((a, b) => b.length - a.length);
}

/** Phone numbers in any formatting: 07700 900123, +44 7700 900123, (01923) 123456. */
function replaceKnownPhone(text: string, phone: string): string {
  const d = digits(phone);
  if (d.length < 7) return text;
  const national = d.startsWith("44") ? "0" + d.slice(2) : d;
  const core = national.replace(/^0/, "");
  const sep = "[\\s\\-().]*";
  const pattern = core.split("").join(sep);
  const re = new RegExp(`(?:(?:\\+|00)44${sep}(?:\\(0\\))?${sep}|0${sep})?${pattern}`, "g");
  return text.replace(re, PLACEHOLDER.phone);
}

const PATTERNS: [RegExp, string][] = [
  // Passwords, PINs and passcodes written into notes: "password: hunter2", "pin is 1234".
  [/\b(pass(?:word|code|phrase)?|pwd|pin|login|log-in|username|user name)\b\s*(?:is|was|=|:|-)?\s*["']?[^\s"',;]+["']?/gi, `$1 ${PLACEHOLDER.secret}`],
  // Emails.
  [/[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}/gi, PLACEHOLDER.email],
  // URLs.
  [/\b(?:https?:\/\/|www\.)[^\s)<>"']+/gi, PLACEHOLDER.url],
  // IPv4 addresses.
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, PLACEHOLDER.ip],
  // UK phone numbers: mobiles, landlines, +44 and 0044 forms, with spaces, dashes or brackets.
  [/(?:(?:\+|00)44\s?(?:\(0\)\s?)?|\(?0)(?:\d[\s\-)]{0,2}){9,10}\d?\b/g, PLACEHOLDER.phone],
  // UK postcodes: WD3 3XX, WD33XX, SW1A 1AA.
  [/\b(?:GIR\s?0AA|[A-PR-UWYZ][A-HK-Y]?\d[A-Z\d]?\s?\d[ABD-HJLNP-UW-Z]{2})\b/gi, PLACEHOLDER.postcode],
  // Street addresses: "12 Baldwins Lane", "Flat 3, 4 High Street", "221b Baker St".
  [/\b(?:(?:flat|unit|apartment|apt)\s*\d+[a-z]?,?\s*)?\d{1,4}[a-z]?,?\s+(?:[A-Z][\p{L}'\-]+\s+){1,3}(?:road|rd|street|st|lane|ln|avenue|ave|close|cl|drive|dr|way|crescent|cres|gardens|gdns|place|pl|court|ct|hill|grove|gr|terrace|mews|parade|park|rise|row|square|sq|walk|view)\b\.?/giu, PLACEHOLDER.address],
  // Company names by suffix: "Smith & Sons Ltd", "Acme Plumbing Limited", "Foo LLP".
  [/\b(?:[A-Z][\p{L}'&\-]*\s+){0,4}(?:[A-Z][\p{L}'&\-]*)\s+(?:[Ll]td|LTD|[Ll]imited|LIMITED|LLP|[Ll]lp|[Pp]lc|PLC)\b\.?/gu, PLACEHOLDER.company],
  // Titled names: "Mrs Patel", "Mr. J Smith", "Dr Okafor".
  [/\b(?:[Mm]rs?|MRS?|[Mm]s|MS|[Mm]iss|MISS|[Mm]x|[Dd]r|DR)\.?\s+(?:[A-Z]\.?\s+)?[A-Z][\p{L}'\-]+(?:\s+[A-Z][\p{L}'\-]+)?/gu, PLACEHOLDER.person],
  // Serial numbers and service tags after a label.
  [/\b(s\/n|serial(?:\s*(?:no|number))?|service\s*tag|imei)\b\s*[:#\-]?\s*[A-Z0-9\-]{5,}/gi, `$1 ${PLACEHOLDER.serial}`],
];

export function anonymise(text: string, known: KnownPii = {}, opts: AnonymiseOptions = {}): string {
  let out = text;

  // Pass 1: known values, longest first so "Sarah Jones" beats "Sarah".
  for (const e of clean(known.emails)) out = replaceTerm(out, e, PLACEHOLDER.email);
  for (const p of clean(known.phones)) out = replaceKnownPhone(out, p);
  for (const a of clean(known.addresses).sort((x, y) => y.length - x.length)) {
    out = replaceTerm(out, a, PLACEHOLDER.address);
  }
  if (!opts.okToName) {
    for (const c of companyTerms(clean(known.companies))) out = replaceTerm(out, c, PLACEHOLDER.company);
  }
  for (const n of nameTerms(clean(known.names))) out = replaceTerm(out, n, PLACEHOLDER.person);

  // Pass 2: patterns. Company-suffix pattern is skipped when naming is allowed.
  for (const [re, rep] of PATTERNS) {
    if (opts.okToName && rep === PLACEHOLDER.company) continue;
    out = out.replace(re, rep);
  }

  out = tidy(out);
  assertClean(out, known, opts);
  return out;
}

/** Collapse repeated placeholders ("the customer the customer") and stray whitespace. */
function tidy(s: string): string {
  return s
    .replace(/\b(the customer)(?:[\s,]+(?:the customer))+/gi, "$1")
    .replace(/(\[[a-z ]+ removed\])(?:[\s,]+\1)+/gi, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/** Throws if any known value is still present. Belt and braces: the AI must never see one. */
export function assertClean(text: string, known: KnownPii, opts: AnonymiseOptions = {}): void {
  const lower = text.toLowerCase();
  const leaks: string[] = [];
  for (const n of nameTerms(clean(known.names))) if (containsWord(lower, n.toLowerCase())) leaks.push("name");
  if (!opts.okToName) {
    for (const c of companyTerms(clean(known.companies))) if (containsWord(lower, c.toLowerCase())) leaks.push("company");
  }
  for (const e of clean(known.emails)) if (lower.includes(e.toLowerCase())) leaks.push("email");
  const textDigits = digits(text);
  for (const p of clean(known.phones)) {
    const core = digits(p).replace(/^44/, "").replace(/^0/, "");
    if (core.length >= 7 && textDigits.includes(core)) leaks.push("phone");
  }
  for (const a of clean(known.addresses)) if (containsWord(lower, a.toLowerCase())) leaks.push("address");
  if (leaks.length) throw new AnonymiseError(`Anonymiser left ${leaks.length} known value(s) in place (${[...new Set(leaks)].join(", ")})`);
}

function containsWord(haystack: string, needle: string): boolean {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escape(needle)}(?![\\p{L}\\p{N}])`, "u").test(haystack);
}
