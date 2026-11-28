import type { Child } from "hono/jsx";

const CSS = `
@font-face{font-family:"DM Sans";font-weight:400;src:url(/fonts/dm-sans-400.woff2) format("woff2")}
@font-face{font-family:"DM Sans";font-weight:700;src:url(/fonts/dm-sans-700.woff2) format("woff2")}
:root{--orange:#ff6600;--navy:#193661;--mid:#20447a;--grey:#c5cbd3;--panel:#1e2a3a;--bg:#f4f6f9;--text:#1b2433;--muted:#5b6678;--card:#fff;--line:#dde2e9;--warn:#fff4e5;--warnline:#ffcf99}
*{box-sizing:border-box}
body{margin:0;font-family:"DM Sans",system-ui,sans-serif;background:var(--bg);color:var(--text);font-size:16px;line-height:1.45}
header{background:var(--navy);color:#fff;border-bottom:4px solid var(--orange);position:sticky;top:0;z-index:5}
header .in{max-width:760px;margin:0 auto;padding:8px 16px;display:flex;align-items:center;gap:4px 14px;flex-wrap:wrap}
header b{font-size:17px;width:100%}
header a{color:#fff;text-decoration:none;font-size:14px;padding:4px 0;opacity:.85}
header a.on{opacity:1;border-bottom:2px solid var(--orange)}
main{max-width:760px;margin:0 auto;padding:16px}
h1{font-size:22px;color:var(--navy);margin:8px 0 12px}
h2{font-size:18px;color:var(--mid);margin:24px 0 8px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px;margin:0 0 16px}
.meta{color:var(--muted);font-size:14px}
.flags{background:var(--warn);border:1px solid var(--warnline);border-radius:8px;padding:8px 12px;margin:10px 0;font-size:14px}
.flags ul{margin:4px 0 0 18px;padding:0}
img.preview{width:60%;max-width:280px;border-radius:8px;display:block;margin:8px 0;border:1px solid var(--line)}
.tabs{display:flex;gap:6px;margin:10px 0 0}
.tabs label{flex:1;text-align:center;padding:8px;border:1px solid var(--line);border-bottom:none;border-radius:8px 8px 0 0;background:#eef1f5;font-size:14px;cursor:pointer}
.panel{display:none;border:1px solid var(--line);border-radius:0 0 8px 8px;padding:10px}
input.tab{display:none}
${["facebook", "instagram", "google"].map((p) => `.t-${p}:checked ~ .tabs .l-${p}{background:#fff;font-weight:700}.t-${p}:checked ~ .p-${p}{display:block}`).join("")}
textarea,input[type=text],input[type=password],input[type=number],input[type=date],select{width:100%;font:inherit;padding:10px;border:1px solid var(--line);border-radius:8px;background:#fff}
textarea{min-height:140px}
label.f{display:block;font-weight:700;margin:14px 0 4px;color:var(--navy)}
.hint{color:var(--muted);font-size:13px;margin-top:2px}
.row{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
button,.btn{font:inherit;font-weight:700;border:0;border-radius:8px;padding:11px 16px;cursor:pointer;text-decoration:none;display:inline-block;text-align:center}
.primary{background:var(--orange);color:#000}
.navy{background:var(--navy);color:#fff}
.ghost{background:#fff;color:var(--navy);border:1px solid var(--line)}
.danger{background:#fff;color:#a32020;border:1px solid #f0c4c4}
.row form{margin:0}
.grow{flex:1}
.note{background:#eaf1fb;border:1px solid #c9daf3;border-radius:8px;padding:10px 12px;margin:0 0 16px;font-size:14px}
.empty{color:var(--muted);text-align:center;padding:30px 0}
table{width:100%;border-collapse:collapse;font-size:14px}
td,th{padding:8px 6px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
pre{white-space:pre-wrap;font:inherit;margin:0}
`;

const COPY_JS = `
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-copy]");
  if (!b) return;
  const text = document.getElementById(b.dataset.copy).innerText;
  try { await navigator.clipboard.writeText(text); b.textContent = "Copied"; }
  catch { const r = document.createRange(); r.selectNodeContents(document.getElementById(b.dataset.copy)); getSelection().removeAllRanges(); getSelection().addRange(r); b.textContent = "Selected: press copy"; }
  setTimeout(() => (b.textContent = b.dataset.label), 1800);
});
`;

export function Layout(props: { title: string; active?: string; authed?: boolean; children?: Child }) {
  const nav = [
    ["/", "Queue"],
    ["/approved", "Approved"],
    ["/upload", "Add photo"],
    ["/sources", "Sources"],
    ["/settings", "Settings"],
  ];
  return (
    <html lang="en-GB">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex" />
        <title>{props.title} · Promo Studio</title>
        <style dangerouslySetInnerHTML={{ __html: CSS }} />
      </head>
      <body>
        <header>
          <div class="in">
            <b>Promo Studio</b>
            {props.authed &&
              nav.map(([href, label]) => (
                <a href={href} class={props.active === href ? "on" : ""}>
                  {label}
                </a>
              ))}
          </div>
        </header>
        <main>{props.children}</main>
        <script dangerouslySetInnerHTML={{ __html: COPY_JS }} />
      </body>
    </html>
  );
}
