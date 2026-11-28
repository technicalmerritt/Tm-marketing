# Promo Studio

Technical Merritt's replacement for AdCentral's social posting. Every post comes from real shop
activity: finished Syncro jobs, new stock, bench photos, offers and calendar dates. Drafts land in a
phone-friendly queue each Sunday evening. John approves, edits, regenerates or bins them, then copies
the approved ones out to Facebook, Instagram and Google.

This is **phase 1 (Drafts only)** from [`PROMO_STUDIO_SPEC.md`](PROMO_STUDIO_SPEC.md). Auto-publishing
(phase 2), the shop screen (phase 3) and the learning loop (phase 4) come later. The database already has
their tables.

## What it does

| When | What |
| --- | --- |
| Daily 06:15 | Snapshots Syncro products and Target Components stock to spot new items, back-in-stock and price drops |
| Sunday 20:00 | Collects resolved Syncro tickets (last 7 days), offers, dates and tips, picks 3–5, drafts them with Claude, renders the cards |
| Hourly | Expires drafts not approved within 7 days |
| Any time | **Draft now** on the Queue page; **Add photo** from the phone |

### Privacy rules built in
- Ticket text is anonymised before it is stored for the AI (`src/lib/anonymise.ts`). Names, companies, emails,
  phone numbers, addresses, postcodes, passwords, serials, IPs and URLs are removed. Device models and faults are kept.
  If any known value survives, the item is never drafted.
- "OK to name" on a ticket keeps the business name only, and redrafts it.
- Logs hold ids and counts only, never text.
- API keys are stored AES-256-GCM encrypted in the database.
- Target's `<price>` is your trade cost. It is never shown, posted or sent to the AI. Public prices come from the
  Syncro retail price (inc VAT), or from a markup rule if you set one.
- The Target integration is read-only. ORDER is not implemented.
- Uploaded photos are re-rendered into a card, so phone location data never reaches a post.

## Run it on TrueNAS SCALE

1. **Make the secrets** on any machine with Node 22 and this repo:
   ```bash
   npm ci
   npm run gen-key          # -> PROMO_MASTER_KEY (keep a copy: losing it loses the saved API keys)
   npm run hash-password    # -> ADMIN_PASSWORD_HASH
   ```
2. **Create a dataset** for the data, e.g. `/mnt/tank/apps/promo-studio`. Give it to UID 1000 (the container's
   `node` user).
3. **Build the image** on the TrueNAS box, or build it elsewhere and push it to a registry:
   ```bash
   docker build -t promo-studio:latest .
   ```
4. **Install as a Custom App** (Apps → Discover Apps → Custom App → Install via YAML). Paste
   `docker-compose.yml` with your two secrets and dataset path filled in.
5. Open `http://<truenas>:3000`. For use away from the shop, put it behind your reverse proxy with HTTPS.
   Over plain http on the LAN, set `SECURE_COOKIES=false`, or the login cookie won't stick.
6. Log in, go to **Settings**, and add:
   - Claude API key
   - Syncro API key (read-only, Tickets + Products)
   - Target account code and XML security code, plus the categories or brands to watch
   - Shop phone, logo PNGs, and your voice brief. Paste 5–10 posts or emails you're happy with at the end of it.

The server needs outbound HTTPS to `api.anthropic.com`, `<subdomain>.syncromsp.com`,
`xml.targetcomponents.co.uk` and `pictureserver.co.uk`.

Back up the dataset folder: `promo.db` plus the `media/` and `uploads/` folders.

## Develop

```bash
npm ci
npm test            # vitest: anonymiser, collectors, selection, drafting job, cards, crypto
npm run typecheck
# Try the UI with sample drafts and no API keys:
export DATA_DIR=./data-demo PROMO_MASTER_KEY=$(npm run -s gen-key)
npx tsx scripts/seed-demo.ts
ADMIN_PASSWORD_HASH=$(npm run -s hash-password) SECURE_COOKIES=false npm run dev
```

Stack: Node 22 + TypeScript (run with `tsx`), Hono with server-rendered pages, Node's built-in SQLite with plain SQL
migrations in `migrations/`, Satori + resvg for the card images, and the Anthropic SDK with structured output.

## Not verified yet

- **Syncro field names** (`resolved_at`, `comments`, `customer.*`, `price_retail`, `quantity`, …) follow Syncro's
  public API but haven't been checked against your live account. Reads are defensive. Run **Draft now** once with
  the key in place and check the first job story.
- **Target Components** parsing is tested against the manual's examples (v3.04), not live responses.
  Target must have XML services switched on for your account.
- **Docker image** has not been built in the dev container. Build it on the TrueNAS box first.
