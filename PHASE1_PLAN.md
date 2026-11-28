# Promo Studio: phase 1 plan (Drafts only)

Status: **approved and built** (28 Nov 2026). See README.md for setup. Changes from the original proposal are listed below.

## Changes made while building

- **Next.js became Hono** with server-rendered pages: less to run on TrueNAS, no build step.
- **Drizzle and better-sqlite3 became Node's built-in SQLite** (`node:sqlite`) with plain SQL migrations: no native module to compile.
- **Extra tables**: `syncro_products` and `target_products` snapshots (needed to spot new stock and price drops), and `job_runs`. `posts` also gained a `cta` column for the Google button.
- **Defaults for the open questions**: public prices come from the Syncro retail price, with an optional markup rule. The Target watch list starts empty, so there are no Target posts until it's filled in. A text wordmark stands in until logo PNGs are uploaded.
- **Model**: `claude-opus-5-5` at low effort with server-side refusal fallback, changeable in Settings.

## Starting point

This repo (`tm-marketing`) is empty. There is no existing app code, so step 1 of the kick-off prompt ("reuse how the app already talks to Syncro and the Target Components feed") has nothing to reuse. Two ways forward:

- **A. Standalone app in this repo (recommended).** Promo Studio is its own small service. It talks to the Syncro REST API directly and can later be linked from, or merged into, the main business app.
- **B. Module inside the main business app.** Attach that repo to the session and I'll redo this plan against its code.

The rest of this plan assumes **A**.

## Proposed stack

| Concern | Choice | Why |
| --- | --- | --- |
| Language | TypeScript on Node 22 | One language for server, UI and card templates |
| Web app | Next.js (App Router), server-rendered, mobile-first | Phone-friendly approval queue with little client JS |
| Database | SQLite via Drizzle ORM, migrations in `drizzle/` | One file on the TrueNAS box, easy backups. Can move to Postgres later |
| Card images | Satori and resvg (JSX to SVG to PNG) | Templates are fixed in code. The AI only supplies text |
| Jobs | `node-cron` in the same process (Sunday 20:00 draft run) plus a "Draft now" button | No extra infrastructure |
| AI | Anthropic SDK (Claude API), structured JSON output | Per-platform variants and "unsure" flags in one call |
| Secrets | AES-256-GCM encryption of tokens in `settings`, with the master key in the `PROMO_MASTER_KEY` env var | Meets "API keys in settings, encrypted" |
| Auth | Single admin login (password hash in env) plus a session cookie | Only John uses it |
| Deploy | Dockerfile and a TrueNAS SCALE custom app, with a volume for the DB and uploads | Self-hosted, no subscription |
| Tests | Vitest | Anonymiser unit tests first |

## Proposed database migration (`0001_init`)

Covers all six tables from the spec now, so later phases don't need to reshape them.

```sql
CREATE TABLE content_items (
  id                 INTEGER PRIMARY KEY,
  source_type        TEXT NOT NULL CHECK (source_type IN ('ticket','product','photo','offer','hook')),
  source_ref         TEXT,                       -- Syncro ticket/product id, upload id, etc.
  raw_summary        TEXT NOT NULL,              -- never sent to the AI, never logged
  anonymised_summary TEXT,
  ok_to_name         INTEGER NOT NULL DEFAULT 0,
  score              REAL,                       -- freshness/priority score used for selection
  photo_path         TEXT,
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (source_type, source_ref)
);

CREATE TABLE posts (
  id               INTEGER PRIMARY KEY,
  content_item_id  INTEGER NOT NULL REFERENCES content_items(id),
  draft_batch      TEXT NOT NULL,                -- e.g. '2026-W48'
  platform         TEXT NOT NULL CHECK (platform IN ('facebook','instagram','google')),
  body             TEXT NOT NULL,
  headline         TEXT,                         -- text for the card template
  image_url        TEXT,
  card_template    TEXT CHECK (card_template IN ('navy','light','photo')),
  flags_json       TEXT,                         -- things the AI was unsure of
  status           TEXT NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft','approved','scheduled','published','failed','binned','expired')),
  scheduled_for    TEXT,
  platform_post_id TEXT,
  error            TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at       TEXT NOT NULL                 -- created_at + 7 days
);
CREATE INDEX posts_status_idx ON posts(status, scheduled_for);

CREATE TABLE post_edits (
  id            INTEGER PRIMARY KEY,
  post_id       INTEGER NOT NULL REFERENCES posts(id),
  original_body TEXT NOT NULL,
  edited_body   TEXT,                            -- null when it's a regenerate
  regen_note    TEXT,
  edited_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE post_metrics (                      -- unused until phase 4
  id          INTEGER PRIMARY KEY,
  post_id     INTEGER NOT NULL REFERENCES posts(id),
  captured_at TEXT NOT NULL,
  reach INTEGER, likes INTEGER, comments INTEGER, clicks INTEGER
);

CREATE TABLE slides (                            -- unused until phase 3
  id              INTEGER PRIMARY KEY,
  content_item_id INTEGER REFERENCES content_items(id),
  type            TEXT NOT NULL,
  headline        TEXT,
  detail_strip    TEXT,
  payload_json    TEXT,
  duration_s      INTEGER NOT NULL DEFAULT 10,
  start_at TEXT, end_at TEXT,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  pinned          INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE settings (                          -- key/value; secrets stored encrypted
  key        TEXT PRIMARY KEY,                   -- voice_brief, posting_schedule, anthropic_api_key, syncro_api_key, screen_token...
  value      TEXT NOT NULL,
  encrypted  INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE offers (                            -- offers and services list (source 4)
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, detail TEXT, price TEXT, active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE hooks (                             -- calendar of hooks (source 5)
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, title TEXT NOT NULL, note TEXT
);
```

Additions beyond the spec's six tables: `offers` and `hooks` (sources 4 and 5 need somewhere to live), plus `draft_batch`, `headline`, `card_template`, `flags_json` and `expires_at` on `posts`. Say if you'd rather keep strictly to the six tables.

## Build order once approved

1. **Scaffold**: Next.js, Drizzle, migration, login, settings page (voice brief, keys, offers, hooks), Dockerfile.
2. **Anonymiser** (`src/lib/anonymise.ts`) with Vitest tests. Strips names (from the Syncro customer and contact records, plus a name-pattern pass), emails, UK phone numbers, company names (the customer's business name and Ltd/LLP patterns) and UK postcodes and street addresses. Keeps device model and fault. It is skipped only when `ok_to_name` is ticked. The drafting job refuses any item without an `anonymised_summary`.
3. **Collectors**
   - Syncro tickets: `GET /api/v1/tickets` filtered to Resolved status and updated in the last 7 days. Pulls subject, problem type, asset/device, resolution comment and created-to-resolved turnaround.
   - Syncro products: `GET /api/v1/products`, diffing against the last run for new items and price drops.
   - Target Components feed: see "Target Components XML collector" below.
   - Phone photo upload: a mobile page with camera capture, a caption and an optional link to a ticket.
4. **Drafting job**: score items, pick 3–5 with the required mix, then one Claude API call per item that returns JSON with the Facebook, Instagram and Google variants, a headline of 6 words or fewer, the card template and any unsure flags. Then render the card PNG.
5. **Approval queue**: mobile cards showing per-platform previews, the source link and the flags. Buttons for Approve, Edit, Regenerate (with a note) and Bin. Every edit or regenerate writes to `post_edits`. Drafts expire after 7 days.
6. **Copy buttons** per approved post: copy the text for Facebook, Instagram or Google, and download the image.

Logging rule throughout: log ids and counts only, never summaries, bodies or customer fields.

## Target Components XML collector

Based on the Target XML Services User Manual v3.04 (October 2023).

**How the service works**
- `POST https://xml.targetcomponents.co.uk/tcxmlv3.asp` with an XML body: `<?xml version="1.0" encoding="UTF-8"?><tcrequest><account>…</account><securitycode>…</securitycode><action>…</action>…</tcrequest>`. All tag names are lower case.
- Auth is the Target account code plus the XML security code Target emailed you. Both are stored encrypted in `settings` as `target_account` and `target_securitycode`.
- Every response has `<result>`. Anything other than `OK` (`INVALID ACCOUNT`, `INVALID SECURITY CODE`, `DOCUMENT ERROR` and so on) stops the run and goes on the settings page as a warning.
- There's no "changed since" option, so the app detects changes itself by diffing against its own snapshot.

**What the collector does**
1. **Daily snapshot**: `STOCKCHECKALL` returns every active product with `stockcode`, `manupartcode`, `weight`, `stock`, `price` and the delivery costs, but no descriptions. These go into a `target_products` snapshot table.
2. **Diff against yesterday**: flag new codes, back-in-stock items (0 to more than 0) and cost drops of at least X%.
3. **Enrich only the flagged items**: `STOCKSEARCH` with the stock code, keeping the exact `stockcode` match. That gives `description`, `extendeddescription` (HTML-encoded), `overview`, `manufacturer`, `category`, `ean`, `warrantydescription` and `imageurl`/`largeimageurl` (400x400, on pictureserver.co.uk). `STOCKCHECK` doesn't help here because it only returns the same small set of fields.
4. **Optional watch list**: `STOCKCAT` for a few category codes you pick (e.g. laptops, SSDs) from `CATEGORIES`. It returns full product data in one call.
5. Only items that pass a filter become `content_items` with `source_type = 'product'`: in stock, in a watched category or brand, and with a retail price known.

**Two rules the manual makes necessary**
- **`<price>` is your trade cost, ex VAT.** It must never appear in a post, a slide or an AI prompt. The public price comes from the Syncro product's retail price, or from a markup rule in settings, shown inc VAT. "Healthy margin" is the retail price minus the Target cost, and it stays internal.
- **Read-only.** The collector only ever uses `STOCKCHECKALL`, `STOCKSEARCH`, `STOCKCAT`, `CATEGORIES` and `BRANDS`. `ORDER` and `ORDERSTATUS` aren't implemented, so the app can't create a basket by accident.

**Extra migration**
```sql
CREATE TABLE target_products (
  stockcode    TEXT PRIMARY KEY,
  manupartcode TEXT,
  description  TEXT,
  manufacturer TEXT,
  category     TEXT,
  ean          TEXT,
  image_url    TEXT,
  stock        INTEGER,
  cost_ex_vat  REAL,                      -- Target <price>; internal only
  prev_stock   INTEGER,
  prev_cost    REAL,
  first_seen   TEXT NOT NULL,
  last_seen    TEXT NOT NULL,
  enriched_at  TEXT
);
```

**Testing**: the XML parser and the diff logic are tested against fixture files built from the manual's examples, so tests don't need your live credentials. The server running the app needs outbound access to `xml.targetcomponents.co.uk` and `pictureserver.co.uk`. This dev container doesn't have it, so live calls get tested on the TrueNAS box.

**Still need from you**: confirm XML services are active on your account (Target has to enable them), and tell me which categories or brands to watch.

## Questions before I start

1. **A or B?** Standalone app here, or a module in the main business app (if so, which repo)?
2. **Target Components**: XML services active on your account? Which categories or brands should it watch? Should the public price come from Syncro's retail price or from a markup rule?
3. **Stack OK?** Next.js, SQLite and Docker on TrueNAS, or do you want this to match what the main app uses?
4. **Logos**: can you add the logo SVGs (dark and light variants) to `assets/brand/`? The PNG will do until then.
