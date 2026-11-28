# Technical Merritt Promo Studio – build spec

Nov 28, 2026 · @John

Exported from the Claude Docs build spec. The "At a glance" diagram is not included in this export.

## Why replace AdCentral

Build a Promo Studio module into the Technical Merritt app so every post and shop-screen slide comes from real shop activity, not a stock library. AdCentral charges $79.99 a month (roughly £60–65 after PayPal conversion) for TV screens, social scheduling and a website ([pricing](https://www.joinadcentral.com/pricing-plans/)). Its social content is generic and not relevant to the shop, which is the part that matters.

"Better" means four things AdCentral cannot do:

- **Real content**: posts built from finished Syncro jobs, new Target Components stock and actual offers.
- **Your voice**: copy written in John's tone, local to Croxley Green and Rickmansworth, never stock filler.
- **One source, two outputs**: the same item becomes a Facebook/Instagram/Google post and a shop-screen slide.
- **Approve, don't write**: drafts appear in a queue each week; John taps approve, edit or bin.

Out of scope: the website and booking side (Sites). The existing site and Syncro's booking cover that.

## At a glance

One module with two outputs: social posts and the shop screen both draw from the same approved content.

_(Diagram: Promo Studio · 5 sources, 1 approval step, 4 outputs.)_

Nothing reaches a platform or the screen without passing the approval queue; John's edits there feed back into the voice brief.

## Content sources

The engine reads five feeds the app already touches, then turns each item into a draft. Customer data never leaves the app: job stories are anonymised before any AI call.

| Source | What it gives | Example post or slide |
| --- | --- | --- |
| Syncro resolved tickets | Fixes done this week: problem type, device, outcome, turnaround | "Laptop wouldn't boot Monday, new SSD and back with its owner Tuesday, data intact." |
| Syncro / Target feed products | New stock, price drops, items with healthy margin | "In stock: 32 GB business laptops, set up and ready to collect." |
| Bench photos (phone upload) | Before/after shots, inside-the-machine shots | Carousel of a cleaned-out fan with a one-line caption |
| Offers and services list | Data erasure with certificates, cloning, MSP support at £78/hour | "Getting rid of an old PC? Certified data wiping, done here." |
| Calendar of hooks | Windows end-of-support dates, Black Friday, back-to-school, scam alerts, bank holidays | "Shop closed Boxing Day, open again 27th." |

Rules for the anonymiser: strip names, emails, phone numbers, company names and addresses; keep device model and fault. John can tick "OK to name" on a ticket for a happy business client who agreed.

## Social module

Every Sunday night the module drafts the week's posts; John approves them in one sitting on his phone, and they publish on schedule to Facebook, Instagram and Google Business Profile.

**Draft generation**

1. Pull the week's items from the content sources and score them: a fresh fix story or new stock beats an evergreen tip.
2. Pick a mix of 3–5 posts: at least one real job, one product or offer, one useful tip or scam warning.
3. Write each post with the Claude API using a fixed voice brief (John's tone, UK spelling, local, no hashtag spam, no emoji walls) plus a per-platform variant: Facebook longer, Instagram caption plus 3–5 tags, Google short with a call-to-action button.
4. Build an image: the bench photo if there is one, otherwise a branded card from a template (logo, colours, headline).
5. Flag anything the AI was unsure of (a price, a claim) for John to check.

**Approval queue** (phone-friendly page)

- Card per post: preview for each platform, scheduled time, source link back to the Syncro ticket or product.
- Buttons: Approve, Edit, Regenerate (with a note such as "shorter" or "funnier"), Bin.
- Nothing publishes without approval. Unapproved drafts expire after 7 days.

**Publishing**

- Facebook Page: Graph API page posts.
- Instagram: the Content Publishing API needs an Instagram professional account linked to the Facebook Page; posting is a two-step container-then-publish call ([Meta docs](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/content-publishing)). Set the `is_ai_generated` flag only when the image itself is AI-generated ([changelog](https://developers.facebook.com/documentation/instagram-platform/changelog)).
- Google Business Profile: `accounts.locations.localPosts.create`, which supports update, offer and event posts with buttons such as Book or Learn more ([Google docs](https://developers.google.com/my-business/content/posts-data)).
- A job runner posts at the scheduled time, retries once on failure and alerts John if it still fails.

**Learning loop**

- Pull likes, comments, reach and Google post views weekly.
- Every edit John makes to a draft is saved; the voice brief is updated monthly from those edits so drafts drift towards how he actually writes.
- Monthly one-screen report: what got engagement, which sources worked, how many enquiries mentioned a post.

## Shop TV screen module

The screen is a web page in full-screen kiosk mode on a cheap player plugged into the TV, showing a rotating playlist built from the same content as the social posts plus live shop data.

**Player**

- Any device that can run a browser full-screen: a Raspberry Pi, an Android TV stick with a kiosk browser, or a mini PC already in stock.
- Opens `/screen/<secret-token>`; the page polls the playlist every 5 minutes and caches slides so it keeps playing if the internet drops.
- Host the player page on the app server or the TrueNAS SCALE box; no cloud subscription needed.
- One layout for this shop: the TV sits behind the counter facing the window, in a 4 m x 4 m space, so every slide serves two readers at once. Top two-thirds: one headline of 6 words or fewer and a price or big number, in type tall enough to read through the glass from the pavement. Bottom third: a detail strip (spec, terms, WhatsApp QR code) for people standing at the counter 1–2 m away.

**Slide types**

| Slide | Source | Refresh |
| --- | --- | --- |
| Approved social post | Social module, auto-added on approval | On approval |
| Offer or service | Offers list (data erasure, cloning, MSP support) | Manual |
| Stock highlight | Syncro / Target feed: price, spec, "in stock now" | Daily |
| This week at the bench | Syncro: count of repairs completed, typical turnaround | Hourly |
| Latest Google review | Google Business Profile reviews, 4 stars and up only | Daily |
| Contact | WhatsApp Business QR code, phone, opening hours | Manual |
| Notice | Closures, holiday hours | Manual, with start/end dates |

**Controls** (in the app)

- Drag to reorder, set seconds per slide, schedule slides by date and time of day.
- Pin mode: hold one slide on screen (e.g. "Back in 10 minutes") until unpinned.
- Preview exactly what the screen is showing now.

## Branding

Every post image and screen slide is built from the [Technical Merritt design system](https://claude.ai/artifact/QEnJSsjdcBiFBiBxy8Eizt): navy and white surfaces, orange as the single accent, DM Sans, and the orange rule. Templates are fixed in code so nothing can go off-brand, and the AI only writes the words.

| Element | Value | Rule |
| --- | --- | --- |
| Brand orange | `#ff6600` | Prices, big numbers, the rule, buttons. Bold and large only, never body text, never tinted or faded |
| Deep navy | `#193661` | Screen background, dark post cards, headings on white |
| Mid navy | `#20447a` | Secondary headings, structure |
| Grey | `#c5cbd3` | Detail-strip text on navy, borders |
| Dark panel | `#1e2a3a` | Screen detail strip |
| Type | DM Sans 700 for headlines, 400 for detail | Self-host the font on the player so it works offline |
| Logo | Dark variant (white text) on navy; light variant (black text) on white | Mark is always black on orange; clear space of one mark-width; full lockup at least 120 px wide |

**Shop screen slide** (one template, all slide types)

- Full-bleed deep navy: reads from the pavement and glares less than white through the window.
- Top two-thirds: white headline, with the price or number in brand orange.
- One orange rule across the slide, splitting headline from detail.
- Bottom third: dark panel with grey detail text, the white-text logo bottom left, WhatsApp QR code on a white tile bottom right.

**Social post images** (three templates)

- Navy card: the screen slide reshaped to 1080 x 1350 for Instagram and Facebook.
- Light card: white background, navy headline, orange rule, black-text logo; for tips and scam warnings.
- Photo card: bench photo on top, navy band below with headline, rule and logo.

**Words**

- Voice brief starts from the website's own lines: "Reliable, transparent, personalised support" and component-level repair; plain-spoken, no jargon, UK spelling, local to Croxley Green.
- Business name is always "Technical Merritt", never "Technical Merit".

To do: upload the logo SVGs to the design system's Logos folder; only the PNG from the website is to hand now.

## Data model

Six tables cover both modules; one content item can produce several platform posts and a screen slide.

| Table | Key fields |
| --- | --- |
| `content_items` | id, source_type (ticket / product / photo / offer / hook), source_ref (Syncro id), raw_summary, anonymised_summary, ok_to_name, created_at |
| `posts` | id, content_item_id, platform (facebook / instagram / google), body, image_url, status (draft / approved / scheduled / published / failed / binned), scheduled_for, platform_post_id, error |
| `post_edits` | post_id, original_body, edited_body, regen_note, edited_at (feeds the voice brief) |
| `post_metrics` | post_id, captured_at, reach, likes, comments, clicks |
| `slides` | id, content_item_id (nullable), type, headline, detail_strip, payload_json, duration_s, start_at, end_at, sort_order, pinned |
| `settings` | voice_brief, brand colours and logo, posting days and times, API tokens (encrypted), screen token |

## Build phases

Ship in four phases, each usable alone, so AdCentral can be cancelled after phase 2.

1. **Drafts only** — content sources, anonymiser, voice brief, Claude API drafting, approval queue. John copies approved posts out by hand. Proves the content is better before any API approvals.
2. **Auto-publishing** — Facebook, Instagram and Google Business Profile connections, scheduler, failure alerts. Cancel AdCentral once a full month has posted cleanly.
3. **Shop screen** — player page, slide types, playlist controls, offline caching, pin mode. Approved posts flow to the screen automatically.
4. **Learning loop** — metrics pull, edit-driven voice updates, monthly report.

Start Meta app review during phase 1: approval for the publishing permissions can take weeks ([overview](https://www.blotato.com/blog/instagram-posting-api)).

## Accounts, setup and running costs

The platform APIs are free; the running cost is Claude API usage, which at 3–5 posts a week should be small next to AdCentral's monthly fee. Check current API pricing before committing.

- [ ] Switch Instagram to a professional (Business) account and link it to the Technical Merritt Facebook Page
- [ ] Create a Meta developer app (Business type); request the Instagram content publish and Page posting permissions. An app used only by its own admins may run without full review: check in the Meta dashboard
- [ ] Create a Google Cloud project and request Google Business Profile API access (Google approves access per project)
- [ ] Get a Claude API key for drafting; store it encrypted in `settings`
- [ ] Confirm Syncro API access for tickets and products (already used elsewhere in the app)
- [ ] Pick the screen player hardware and mount it behind the TV
- [ ] Write the first voice brief: paste 5–10 posts or emails John is happy with

Decided: the TV is behind the counter facing the window, so the screen uses one combined layout (pavement headline plus counter detail strip). Mount it high enough to clear the counter and anyone standing at it, and test glare from the window at midday before fixing the brightness.

## Kick-off prompt for Claude Code

Paste this into Claude Code in the business app repo, with this doc exported as Markdown alongside it.

```markdown
Read PROMO_STUDIO_SPEC.md. Build phase 1 only (Drafts only) as a new "Promo Studio" module in this app.

Before writing code:
1. Look at how the app already talks to Syncro and the Target Components feed, and reuse that.
2. Propose the database migrations for the tables in the Data model section.
3. Show me the plan and wait for my OK.

Then build:
- Collectors for resolved Syncro tickets (last 7 days), new or changed products, and a phone photo upload.
- An anonymiser that strips names, emails, phones, company names and addresses before any AI call, with unit tests.
- A drafting job (weekly, plus a "draft now" button) using the Claude API and the voice brief in settings.
- A phone-friendly approval queue: approve, edit, regenerate with a note, bin. Save every edit to post_edits.
- A "copy for Facebook / Instagram / Google" button per approved post (no auto-publishing yet).

Use the brand tokens and slide/card templates in the Branding section exactly; text is the only thing the AI generates. UK English throughout. No customer data in logs. Keep API keys in settings, encrypted.
```
