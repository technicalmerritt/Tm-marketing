-- Promo Studio initial schema. All six spec tables, plus offers, hooks and
-- the Syncro / Target product snapshots used to detect new stock and price drops.

CREATE TABLE content_items (
  id                 INTEGER PRIMARY KEY,
  source_type        TEXT NOT NULL CHECK (source_type IN ('ticket','product','photo','offer','hook')),
  source_ref         TEXT NOT NULL,              -- Syncro ticket/product id, target:<code>, upload id, offer:<id>, hook:<id>, tip:<n>
  source_url         TEXT,                       -- link back to Syncro, shown on the approval card
  raw_summary        TEXT NOT NULL,              -- may hold customer data: never sent to the AI, never logged
  anonymised_summary TEXT,                       -- the only text the AI sees
  facts_json         TEXT,                       -- structured, non-personal facts (device, turnaround, public price)
  ok_to_name         INTEGER NOT NULL DEFAULT 0,
  score              REAL NOT NULL DEFAULT 0,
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
  headline         TEXT,
  cta              TEXT,                         -- Google button: LEARN_MORE / CALL / BOOK
  image_url        TEXT,
  card_template    TEXT CHECK (card_template IN ('navy','light','photo')),
  flags_json       TEXT,                         -- things the AI was unsure of
  status           TEXT NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft','approved','scheduled','published','failed','binned','expired')),
  scheduled_for    TEXT,
  platform_post_id TEXT,
  error            TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at       TEXT NOT NULL
);
CREATE INDEX posts_status_idx ON posts(status, scheduled_for);
CREATE INDEX posts_item_idx ON posts(content_item_id, draft_batch);

CREATE TABLE post_edits (
  id            INTEGER PRIMARY KEY,
  post_id       INTEGER NOT NULL REFERENCES posts(id),
  original_body TEXT NOT NULL,
  edited_body   TEXT,                            -- null for a regenerate
  regen_note    TEXT,
  edited_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE post_metrics (                      -- phase 4
  id          INTEGER PRIMARY KEY,
  post_id     INTEGER NOT NULL REFERENCES posts(id),
  captured_at TEXT NOT NULL,
  reach INTEGER, likes INTEGER, comments INTEGER, clicks INTEGER
);

CREATE TABLE slides (                            -- phase 3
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

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  encrypted  INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE offers (
  id     INTEGER PRIMARY KEY,
  title  TEXT NOT NULL,
  detail TEXT,
  price  TEXT,                                   -- public price text, e.g. '£78/hour'
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE hooks (
  id    INTEGER PRIMARY KEY,
  date  TEXT NOT NULL,                           -- YYYY-MM-DD
  title TEXT NOT NULL,
  note  TEXT
);

CREATE TABLE syncro_products (
  id            INTEGER PRIMARY KEY,             -- Syncro product id
  name          TEXT NOT NULL,
  description   TEXT,
  category      TEXT,
  upc_code      TEXT,
  price_retail  REAL,
  quantity      REAL,
  prev_price    REAL,
  prev_quantity REAL,
  disabled      INTEGER NOT NULL DEFAULT 0,
  first_seen    TEXT NOT NULL,
  last_seen     TEXT NOT NULL
);

CREATE TABLE target_products (
  stockcode    TEXT PRIMARY KEY,
  manupartcode TEXT,
  description  TEXT,
  manufacturer TEXT,
  category     TEXT,
  ean          TEXT,
  image_url    TEXT,
  stock        INTEGER,
  cost_ex_vat  REAL,                             -- Target <price>: trade cost, internal only
  prev_stock   INTEGER,
  prev_cost    REAL,
  first_seen   TEXT NOT NULL,
  last_seen    TEXT NOT NULL,
  enriched_at  TEXT
);

CREATE TABLE job_runs (
  id          INTEGER PRIMARY KEY,
  job         TEXT NOT NULL,
  started_at  TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT,
  ok          INTEGER,
  summary     TEXT                               -- counts only
);

-- Starting offers from the spec. Edit them on the Offers page.
INSERT INTO offers (title, detail, price) VALUES
  ('Certified data erasure', 'Old PC or laptop wiped properly, with a certificate for your records', NULL),
  ('Drive cloning', 'Move everything to a new SSD or a new machine, nothing left behind', NULL),
  ('MSP support for local businesses', 'Ongoing IT support from the shop down the road', '£78/hour');

-- England and Wales bank holidays (gov.uk). Add Black Friday, scam alerts and so on in the app.
INSERT INTO hooks (date, title) VALUES
  ('2026-12-25', 'Christmas Day bank holiday'),
  ('2026-12-28', 'Boxing Day bank holiday (substitute day)'),
  ('2027-01-01', 'New Year''s Day bank holiday'),
  ('2027-03-26', 'Good Friday bank holiday'),
  ('2027-03-29', 'Easter Monday bank holiday'),
  ('2027-05-03', 'Early May bank holiday'),
  ('2027-05-31', 'Spring bank holiday'),
  ('2027-08-30', 'Summer bank holiday'),
  ('2027-12-27', 'Christmas Day bank holiday (substitute day)'),
  ('2027-12-28', 'Boxing Day bank holiday (substitute day)');
