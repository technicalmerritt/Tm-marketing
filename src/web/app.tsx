import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { Hono, type Context } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import type { DB } from "../db/index.js";
import { cookieSecret, verifyPassword } from "../lib/crypto.js";
import { log } from "../lib/log.js";
import { SECRET_KEYS, type Settings } from "../lib/settings.js";
import { addPhoto } from "../collectors/local.js";
import { collectTicket, SyncroClient } from "../collectors/syncro.js";
import { regenerate } from "../drafting/job.js";
import { Layout } from "./layout.js";

export interface AppDeps {
  db: DB;
  settings: Settings;
  masterKey: Buffer;
  adminPasswordHash: string;
  mediaDir: string;
  uploadsDir: string;
  secureCookies: boolean;
  /** Runs collect + draft in the background. */
  startDraftRun: () => { started: boolean };
}

const SESSION = "ps_session";
const SESSION_DAYS = 30;
const require = createRequire(import.meta.url);

type Post = {
  id: number; content_item_id: number; draft_batch: string; platform: "facebook" | "instagram" | "google";
  body: string; headline: string | null; cta: string | null; image_url: string | null; flags_json: string | null;
  status: string; scheduled_for: string | null; source_type: string; source_url: string | null; ok_to_name: number;
};

const PLATFORM_LABEL = { facebook: "Facebook", instagram: "Instagram", google: "Google" } as const;

const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" }) : "Not scheduled";

function groupPosts(rows: Post[]) {
  const groups = new Map<string, Post[]>();
  for (const r of rows) {
    const k = `${r.content_item_id}|${r.draft_batch}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.values()].map((posts) => ({
    itemId: posts[0].content_item_id,
    batch: posts[0].draft_batch,
    first: posts[0],
    posts: (["facebook", "instagram", "google"] as const).map((p) => posts.find((x) => x.platform === p)).filter(Boolean) as Post[],
  }));
}

const SOURCE_LABEL: Record<string, string> = { ticket: "Syncro job", photo: "Bench photo", product: "Stock", offer: "Offer", hook: "Tip or date" };

export function createApp(deps: AppDeps) {
  const { db, settings } = deps;
  const secret = cookieSecret(deps.masterKey);
  const app = new Hono();
  const failedLogins = new Map<string, { n: number; until: number }>();

  // ------------------------------------------------------------ static
  app.get("/healthz", (c) => c.text("ok"));
  app.get("/fonts/:file", (c) => {
    const m = /^dm-sans-(400|700)\.woff2$/.exec(c.req.param("file"));
    if (!m) return c.notFound();
    const file = require.resolve(`@fontsource/dm-sans/files/dm-sans-latin-${m[1]}-normal.woff2`);
    return c.body(fs.readFileSync(file), 200, { "Content-Type": "font/woff2", "Cache-Control": "public, max-age=31536000" });
  });

  // ------------------------------------------------------------ auth
  const authed = async (c: Context) => {
    const v = await getSignedCookie(c, secret, SESSION);
    return typeof v === "string" && v.startsWith("admin:") && Number(v.slice(6)) > Date.now();
  };

  app.use("*", async (c, next) => {
    // Same-origin check for every form post (the session cookie is also SameSite=Strict).
    if (c.req.method === "POST") {
      const origin = c.req.header("origin");
      const host = c.req.header("x-forwarded-host") ?? c.req.header("host");
      if (origin && host && new URL(origin).host !== host) return c.text("Cross-site request refused", 403);
    }
    const open = c.req.path === "/login" || c.req.path === "/healthz" || c.req.path.startsWith("/fonts/");
    if (!open && !(await authed(c))) return c.redirect("/login");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "same-origin");
    await next();
  });

  app.get("/login", (c) =>
    c.html(
      <Layout title="Log in">
        <h1>Log in</h1>
        {c.req.query("e") ? <div class="flags">That password didn't work.</div> : null}
        <form method="post" action="/login" class="card">
          <label class="f" for="pw">Password</label>
          <input id="pw" type="password" name="password" autocomplete="current-password" required autofocus />
          <div class="row"><button class="primary grow">Log in</button></div>
        </form>
      </Layout>,
    ),
  );

  app.post("/login", async (c) => {
    const ip = c.req.header("x-forwarded-for")?.split(",")[0].trim() ?? "local";
    const f = failedLogins.get(ip);
    if (f && f.n >= 10 && f.until > Date.now()) return c.text("Too many attempts. Try again in 15 minutes.", 429);
    const form = await c.req.parseBody();
    if (!verifyPassword(String(form.password ?? ""), deps.adminPasswordHash)) {
      failedLogins.set(ip, { n: (f?.until ?? 0) > Date.now() ? (f!.n + 1) : 1, until: Date.now() + 15 * 60_000 });
      log.warn("auth.failed");
      return c.redirect("/login?e=1");
    }
    failedLogins.delete(ip);
    await setSignedCookie(c, SESSION, `admin:${Date.now() + SESSION_DAYS * 86_400_000}`, secret, {
      httpOnly: true, secure: deps.secureCookies, sameSite: "Strict", path: "/", maxAge: SESSION_DAYS * 86_400,
    });
    return c.redirect("/");
  });

  app.post("/logout", (c) => {
    deleteCookie(c, SESSION, { path: "/" });
    return c.redirect("/login");
  });

  // ------------------------------------------------------------ media (behind auth)
  app.get("/media/:dir/:file", (c) => {
    const dir = c.req.param("dir");
    const file = path.basename(c.req.param("file"));
    const base = dir === "cards" ? path.join(deps.mediaDir, "cards") : dir === "uploads" ? deps.uploadsDir : null;
    if (!base) return c.notFound();
    const full = path.join(base, file);
    if (!fs.existsSync(full)) return c.notFound();
    const type = file.endsWith(".png") ? "image/png" : "image/jpeg";
    const headers: Record<string, string> = { "Content-Type": type, "Cache-Control": "private, max-age=86400" };
    if (c.req.query("download")) headers["Content-Disposition"] = `attachment; filename="${file}"`;
    return c.body(fs.readFileSync(full), 200, headers);
  });

  // ------------------------------------------------------------ queue
  app.get("/", (c) => {
    const rows = db
      .prepare(
        `SELECT p.*, ci.source_type, ci.source_url, ci.ok_to_name FROM posts p JOIN content_items ci ON ci.id = p.content_item_id
         WHERE p.status = 'draft' ORDER BY p.scheduled_for IS NULL, p.scheduled_for, p.id`,
      )
      .all() as Post[];
    const groups = groupPosts(rows);
    const lastRun = db.prepare("SELECT * FROM job_runs WHERE job = 'draft' ORDER BY id DESC LIMIT 1").get() as
      | { started_at: string; finished_at: string | null; ok: number | null; summary: string | null }
      | undefined;
    const msg = c.req.query("m");
    return c.html(
      <Layout title="Queue" active="/" authed>
        <h1>This week's drafts</h1>
        {msg ? <div class="note">{msg}</div> : null}
        {!settings.has("anthropic_api_key") ? <div class="flags">Add the Claude API key in <a href="/settings">Settings</a> before drafting.</div> : null}
        <div class="row" style="margin:0 0 16px">
          <form method="post" action="/draft-now"><button class="navy">Draft now</button></form>
          <span class="meta" style="align-self:center">
            {lastRun ? `Last run ${fmtDate(lastRun.started_at.replace(" ", "T") + "Z")}${lastRun.finished_at ? "" : " (running…)"}` : "No runs yet"}
            {lastRun?.summary ? ` · ${lastRun.summary}` : ""}
          </span>
        </div>
        {groups.length === 0 ? <div class="empty">Nothing waiting. New drafts arrive every Sunday evening.</div> : null}
        {groups.map((g) => {
          const flags = JSON.parse(g.first.flags_json ?? "[]") as string[];
          const k = `${g.itemId}-${g.batch}`;
          return (
            <div class="card">
              <div class="meta">
                {SOURCE_LABEL[g.first.source_type] ?? g.first.source_type} · {fmtDate(g.first.scheduled_for)}
                {g.first.source_url ? <> · <a href={g.first.source_url} target="_blank" rel="noopener">Open in Syncro</a></> : null}
              </div>
              {g.first.image_url ? <img class="preview" src={g.first.image_url} alt={g.first.headline ?? ""} loading="lazy" /> : null}
              {flags.length ? (
                <div class="flags"><b>Check before approving</b><ul>{flags.map((f) => <li>{f}</li>)}</ul></div>
              ) : null}
              {g.posts.map((p, i) => <input class={`tab t-${p.platform}`} type="radio" name={`tab-${k}`} id={`tab-${k}-${p.platform}`} checked={i === 0} />)}
              <div class="tabs">
                {g.posts.map((p) => <label class={`l-${p.platform}`} for={`tab-${k}-${p.platform}`}>{PLATFORM_LABEL[p.platform]}</label>)}
              </div>
              {g.posts.map((p) => (
                <div class={`panel p-${p.platform}`}>
                  <form method="post" action={`/posts/${p.id}/edit`}>
                    <textarea name="body" aria-label={`${PLATFORM_LABEL[p.platform]} text`}>{p.body}</textarea>
                    {p.platform === "google" && p.cta ? <div class="hint">Button: {p.cta.replace("_", " ").toLowerCase()}</div> : null}
                    <div class="row"><button class="ghost">Save edit</button></div>
                  </form>
                </div>
              ))}
              <div class="row">
                <form method="post" action={`/items/${g.itemId}/${g.batch}/approve`} class="grow"><button class="primary" style="width:100%">Approve</button></form>
                <form method="post" action={`/items/${g.itemId}/${g.batch}/bin`}><button class="danger">Bin</button></form>
              </div>
              <form method="post" action={`/items/${g.itemId}/${g.batch}/regenerate`} class="row">
                <input type="text" name="note" placeholder='Regenerate with a note, e.g. "shorter" or "funnier"' class="grow" style="flex:1;min-width:180px" required />
                <button class="ghost">Regenerate</button>
              </form>
              {g.first.source_type === "ticket" ? (
                <form method="post" action={`/items/${g.itemId}/ok-to-name`} class="row">
                  <button class="ghost">{g.first.ok_to_name ? "Stop naming this client" : "OK to name this client"}</button>
                  <span class="hint" style="align-self:center">Only for a business client who agreed. Redrafts from Syncro.</span>
                </form>
              ) : null}
            </div>
          );
        })}
        <form method="post" action="/logout"><button class="ghost">Log out</button></form>
      </Layout>,
    );
  });

  app.post("/draft-now", (c) => {
    const r = deps.startDraftRun();
    return c.redirect("/?m=" + encodeURIComponent(r.started ? "Drafting started. Refresh in a minute or two." : "A run is already going."));
  });

  const setStatus = (status: "approved" | "binned") => (c: Context) => {
    const id = Number(c.req.param("id"));
    const batch = c.req.param("batch") ?? "";
    db.prepare("UPDATE posts SET status = ? WHERE content_item_id = ? AND draft_batch = ? AND status = 'draft'").run(status, id, batch);
    log.info(`post.${status}`, { item_id: id, batch });
    return c.redirect(status === "approved" ? "/?m=Approved.+Copy+it+out+from+the+Approved+page." : "/?m=Binned.");
  };
  app.post("/items/:id/:batch/approve", setStatus("approved"));
  app.post("/items/:id/:batch/bin", setStatus("binned"));

  app.post("/items/:id/:batch/regenerate", async (c) => {
    const note = String((await c.req.parseBody()).note ?? "").trim().slice(0, 200);
    try {
      await regenerate({ db, settings, mediaDir: deps.mediaDir }, Number(c.req.param("id")), c.req.param("batch"), note || "try again");
      return c.redirect("/?m=Regenerated.");
    } catch (e) {
      log.error("post.regenerate_failed", e);
      return c.redirect("/?m=" + encodeURIComponent("Regenerate failed. Check the Claude API key in Settings."));
    }
  });

  app.post("/posts/:id/edit", async (c) => {
    const id = Number(c.req.param("id"));
    const body = String((await c.req.parseBody()).body ?? "").trim();
    const post = db.prepare("SELECT body FROM posts WHERE id = ? AND status IN ('draft','approved')").get(id) as { body: string } | undefined;
    if (post && body && body !== post.body) {
      db.prepare("INSERT INTO post_edits (post_id, original_body, edited_body) VALUES (?, ?, ?)").run(id, post.body, body);
      db.prepare("UPDATE posts SET body = ? WHERE id = ?").run(body, id);
    }
    return c.redirect(c.req.header("referer")?.includes("/approved") ? "/approved" : "/?m=Saved.");
  });

  app.post("/items/:id/ok-to-name", async (c) => {
    const id = Number(c.req.param("id"));
    const item = db.prepare("SELECT source_ref, ok_to_name FROM content_items WHERE id = ? AND source_type = 'ticket'").get(id) as
      | { source_ref: string; ok_to_name: number }
      | undefined;
    if (!item) return c.redirect("/");
    db.prepare("UPDATE content_items SET ok_to_name = ? WHERE id = ?").run(item.ok_to_name ? 0 : 1, id);
    try {
      await collectTicket(db, SyncroClient.fromSettings(settings), { id: item.source_ref });
      const batch = db.prepare("SELECT draft_batch FROM posts WHERE content_item_id = ? AND status = 'draft' LIMIT 1").get(id) as { draft_batch: string } | undefined;
      if (batch) await regenerate({ db, settings, mediaDir: deps.mediaDir }, id, batch.draft_batch, item.ok_to_name ? "do not name the client" : "the client agreed to be named");
      return c.redirect("/?m=Updated+and+redrafted.");
    } catch (e) {
      log.error("item.ok_to_name_failed", e, { item_id: id });
      return c.redirect("/?m=" + encodeURIComponent("Saved, but the redraft failed. Try Regenerate."));
    }
  });

  // ------------------------------------------------------------ approved / copy out
  app.get("/approved", (c) => {
    const rows = db
      .prepare(
        `SELECT p.*, ci.source_type, ci.source_url, ci.ok_to_name FROM posts p JOIN content_items ci ON ci.id = p.content_item_id
         WHERE p.status = 'approved' ORDER BY p.scheduled_for IS NULL, p.scheduled_for DESC, p.id DESC LIMIT 60`,
      )
      .all() as Post[];
    const groups = groupPosts(rows);
    return c.html(
      <Layout title="Approved" active="/approved" authed>
        <h1>Approved posts</h1>
        <div class="note">Phase 1: copy each post out by hand. Download the image, then paste the text into Facebook, Instagram or your Google Business Profile.</div>
        {groups.length === 0 ? <div class="empty">Nothing approved yet.</div> : null}
        {groups.map((g) => (
          <div class="card">
            <div class="meta">{SOURCE_LABEL[g.first.source_type]} · post {fmtDate(g.first.scheduled_for)}</div>
            {g.first.image_url ? (
              <>
                <img class="preview" src={g.first.image_url} alt={g.first.headline ?? ""} loading="lazy" />
                <a class="btn ghost" href={`${g.first.image_url}?download=1`}>Download image</a>
              </>
            ) : null}
            {g.posts.map((p) => (
              <div style="margin-top:14px">
                <b>{PLATFORM_LABEL[p.platform]}</b>
                {p.platform === "google" && p.cta ? <span class="meta"> · button: {p.cta.replace("_", " ").toLowerCase()}</span> : null}
                <div class="panel" style="display:block;border-radius:8px;margin-top:6px"><pre id={`copy-${p.id}`}>{p.body}</pre></div>
                <div class="row">
                  <button class="primary" data-copy={`copy-${p.id}`} data-label={`Copy for ${PLATFORM_LABEL[p.platform]}`}>Copy for {PLATFORM_LABEL[p.platform]}</button>
                </div>
              </div>
            ))}
          </div>
        ))}
      </Layout>,
    );
  });

  // ------------------------------------------------------------ photo upload
  app.get("/upload", (c) =>
    c.html(
      <Layout title="Add photo" active="/upload" authed>
        <h1>Add a bench photo</h1>
        {c.req.query("m") ? <div class="note">{c.req.query("m")}</div> : null}
        <form method="post" action="/upload" enctype="multipart/form-data" class="card">
          <label class="f" for="photo">Photo</label>
          <input id="photo" type="file" name="photo" accept="image/jpeg,image/png" capture="environment" required />
          <div class="hint">JPEG or PNG, up to 15 MB. Location data is dropped: posts use a re-rendered card, not your original file.</div>
          <label class="f" for="caption">One line about it</label>
          <input id="caption" type="text" name="caption" maxlength={300} placeholder="Fan clogged solid, cleaned and repasted, runs 20°C cooler" required />
          <label class="f" for="ticket">Syncro ticket number (optional)</label>
          <input id="ticket" type="text" name="ticket" inputmode="numeric" />
          <div class="row"><button class="primary grow">Add to next week's drafts</button></div>
        </form>
      </Layout>,
    ),
  );

  app.post("/upload", async (c) => {
    const form = await c.req.parseBody();
    const file = form.photo;
    if (!(file instanceof File)) return c.redirect("/upload?m=Choose+a+photo.");
    if (file.size > 15 * 1024 * 1024) return c.redirect("/upload?m=That+photo+is+over+15+MB.");
    const buf = Buffer.from(await file.arrayBuffer());
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
    const isPng = buf.subarray(1, 4).toString() === "PNG";
    if (!isJpeg && !isPng) return c.redirect("/upload?m=" + encodeURIComponent("Only JPEG or PNG. On iPhone, set Camera > Formats > Most Compatible."));
    fs.mkdirSync(deps.uploadsDir, { recursive: true });
    const name = `${crypto.randomUUID()}.${isPng ? "png" : "jpg"}`;
    const full = path.join(deps.uploadsDir, name);
    fs.writeFileSync(full, buf);
    try {
      addPhoto(db, { photoPath: full, caption: String(form.caption ?? "").trim(), ticketNumber: String(form.ticket ?? "").trim() });
    } catch (e) {
      fs.rmSync(full, { force: true });
      log.error("upload.failed", e);
      return c.redirect("/upload?m=" + encodeURIComponent("Couldn't use that caption. Leave out names and contact details."));
    }
    log.info("upload.added", { bytes: buf.length });
    return c.redirect("/upload?m=" + encodeURIComponent("Added. It'll be in the next drafts, or press Draft now on the Queue."));
  });

  // ------------------------------------------------------------ sources: offers and hooks
  app.get("/sources", (c) => {
    const offers = db.prepare("SELECT * FROM offers ORDER BY active DESC, id").all() as { id: number; title: string; detail: string | null; price: string | null; active: number }[];
    const hooks = db.prepare("SELECT * FROM hooks WHERE date >= date('now', '-1 day') ORDER BY date LIMIT 50").all() as { id: number; date: string; title: string; note: string | null }[];
    return c.html(
      <Layout title="Sources" active="/sources" authed>
        <h1>Offers and dates</h1>
        <h2>Offers and services</h2>
        <div class="card">
          <table>
            {offers.map((o) => (
              <tr>
                <td><b>{o.title}</b>{o.price ? ` · ${o.price}` : ""}<div class="meta">{o.detail}</div></td>
                <td style="width:90px">
                  <form method="post" action={`/offers/${o.id}/toggle`}><button class="ghost">{o.active ? "Pause" : "Use"}</button></form>
                </td>
              </tr>
            ))}
          </table>
          <form method="post" action="/offers">
            <label class="f">New offer</label>
            <input type="text" name="title" placeholder="Title" required />
            <input type="text" name="detail" placeholder="One line on who it's for" style="margin-top:8px" />
            <input type="text" name="price" placeholder="Public price, inc VAT (optional), e.g. £49" style="margin-top:8px" />
            <div class="row"><button class="navy">Add offer</button></div>
          </form>
        </div>
        <h2>Calendar of hooks</h2>
        <div class="card">
          <table>
            {hooks.map((h) => (
              <tr>
                <td style="width:110px">{h.date}</td>
                <td>{h.title}<div class="meta">{h.note}</div></td>
                <td style="width:90px"><form method="post" action={`/hooks/${h.id}/delete`}><button class="danger">Delete</button></form></td>
              </tr>
            ))}
          </table>
          <form method="post" action="/hooks">
            <label class="f">New date</label>
            <input type="date" name="date" required />
            <input type="text" name="title" placeholder='e.g. "Shop closed Boxing Day"' style="margin-top:8px" required />
            <input type="text" name="note" placeholder='Detail, e.g. "Open again 27th, 9am"' style="margin-top:8px" />
            <div class="row"><button class="navy">Add date</button></div>
          </form>
        </div>
      </Layout>,
    );
  });

  app.post("/offers", async (c) => {
    const f = await c.req.parseBody();
    db.prepare("INSERT INTO offers (title, detail, price) VALUES (?, ?, ?)").run(String(f.title).trim(), String(f.detail ?? "").trim() || null, String(f.price ?? "").trim() || null);
    return c.redirect("/sources");
  });
  app.post("/offers/:id/toggle", (c) => {
    db.prepare("UPDATE offers SET active = 1 - active WHERE id = ?").run(Number(c.req.param("id")));
    return c.redirect("/sources");
  });
  app.post("/hooks", async (c) => {
    const f = await c.req.parseBody();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(f.date))) return c.redirect("/sources");
    db.prepare("INSERT INTO hooks (date, title, note) VALUES (?, ?, ?)").run(String(f.date), String(f.title).trim(), String(f.note ?? "").trim() || null);
    return c.redirect("/sources");
  });
  app.post("/hooks/:id/delete", (c) => {
    db.prepare("DELETE FROM hooks WHERE id = ?").run(Number(c.req.param("id")));
    return c.redirect("/sources");
  });

  // ------------------------------------------------------------ settings
  const FIELDS: { key: string; label: string; hint?: string; type?: "text" | "textarea" | "secret" | "number" | "select"; options?: string[] }[] = [
    { key: "voice_brief", label: "Voice brief", type: "textarea", hint: "How posts should sound. Paste 5–10 posts or emails you're happy with at the end." },
    { key: "anthropic_api_key", label: "Claude API key", type: "secret" },
    { key: "anthropic_model", label: "Claude model", hint: "claude-opus-5-5 by default. claude-sonnet-5-5 or claude-haiku-5-5 cost less." },
    { key: "posts_per_week", label: "Posts per week", type: "number", hint: "3 to 5." },
    { key: "posting_schedule", label: "Posting times", type: "textarea", hint: 'One per line, e.g. "Mon 10:00".' },
    { key: "business_phone", label: "Shop phone", hint: "Shown on cards and offered to the AI for calls to action." },
    { key: "business_website", label: "Website" },
    { key: "syncro_subdomain", label: "Syncro subdomain", hint: "The bit before .syncromsp.com." },
    { key: "syncro_api_key", label: "Syncro API key", type: "secret", hint: "Read-only token with Tickets and Products access." },
    { key: "vat_rate", label: "VAT rate %", type: "number" },
    { key: "syncro_retail_includes_vat", label: "Syncro retail prices include VAT?", type: "select", options: ["false", "true"] },
    { key: "target_account", label: "Target account code", type: "secret" },
    { key: "target_securitycode", label: "Target XML security code", type: "secret" },
    { key: "target_watch_categories", label: "Target categories to watch", hint: "Category codes, comma-separated (e.g. PRIN, FALQ). Empty means no Target posts." },
    { key: "target_watch_brands", label: "Target brands to watch", hint: "Comma-separated, e.g. Lenovo, Crucial." },
    { key: "target_cost_drop_percent", label: "Target cost drop to count as a price drop (%)", type: "number" },
    { key: "target_markup_percent", label: "Markup for Target items not in Syncro (%)", type: "number", hint: "Leave empty to only post Target items that have a Syncro retail price." },
    { key: "tip_topics", label: "Tip and scam-warning topics", type: "textarea", hint: "One per line." },
  ];

  app.get("/settings", (c) =>
    c.html(
      <Layout title="Settings" active="/settings" authed>
        <h1>Settings</h1>
        {c.req.query("m") ? <div class="note">{c.req.query("m")}</div> : null}
        <form method="post" action="/settings" class="card">
          {FIELDS.map((f) => (
            <>
              <label class="f" for={f.key}>{f.label}</label>
              {f.type === "textarea" ? (
                <textarea id={f.key} name={f.key}>{settings.get(f.key)}</textarea>
              ) : f.type === "secret" ? (
                <input id={f.key} type="password" name={f.key} autocomplete="off" placeholder={settings.has(f.key) ? "Saved. Type a new value to replace it." : "Not set"} />
              ) : f.type === "select" ? (
                <select id={f.key} name={f.key}>{f.options!.map((o) => <option value={o} selected={settings.get(f.key) === o}>{o === "true" ? "Yes" : "No"}</option>)}</select>
              ) : (
                <input id={f.key} type={f.type === "number" ? "number" : "text"} name={f.key} value={settings.get(f.key)} step="any" />
              )}
              {f.hint ? <div class="hint">{f.hint}</div> : null}
            </>
          ))}
          <div class="row"><button class="primary grow">Save settings</button></div>
        </form>
        <form method="post" action="/settings/logo" enctype="multipart/form-data" class="card">
          <b>Logo</b>
          <div class="hint">PNG with a transparent background. Until these are added, cards use a text wordmark.</div>
          <label class="f">White-text version (for navy cards)</label>
          <input type="file" name="logo_dark" accept="image/png" />
          <label class="f">Black-text version (for white cards)</label>
          <input type="file" name="logo_light" accept="image/png" />
          <div class="row"><button class="navy">Upload logo</button></div>
        </form>
      </Layout>,
    ),
  );

  app.post("/settings", async (c) => {
    const form = await c.req.parseBody();
    for (const f of FIELDS) {
      const v = form[f.key];
      if (typeof v !== "string") continue;
      if (SECRET_KEYS.has(f.key) && v.trim() === "") continue; // blank secret field = keep existing
      if (f.key === "posts_per_week") {
        settings.set(f.key, String(Math.min(5, Math.max(3, Number(v) || 4))));
        continue;
      }
      settings.set(f.key, SECRET_KEYS.has(f.key) ? v.trim() : v.replace(/\r\n/g, "\n"));
    }
    log.info("settings.saved");
    return c.redirect("/settings?m=Saved.");
  });

  app.post("/settings/logo", async (c) => {
    const form = await c.req.parseBody();
    const dir = path.join(deps.mediaDir, "brand");
    fs.mkdirSync(dir, { recursive: true });
    for (const [field, out] of [["logo_dark", "logo-dark.png"], ["logo_light", "logo-light.png"]] as const) {
      const file = form[field];
      if (!(file instanceof File) || file.size === 0) continue;
      const buf = Buffer.from(await file.arrayBuffer());
      if (buf.subarray(1, 4).toString() !== "PNG") return c.redirect("/settings?m=Logos+must+be+PNG.");
      fs.writeFileSync(path.join(dir, out), buf);
    }
    return c.redirect("/settings?m=Logo+saved.+New+drafts+will+use+it.");
  });

  return app;
}
