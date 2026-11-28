/**
 * Branded post images. Templates are fixed here: the AI supplies only the headline and the
 * price/number text. Brand tokens from the Technical Merritt design system.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import satori from "satori";
import { Resvg } from "@resvg/resvg-js";

export const BRAND = {
  orange: "#ff6600",
  deepNavy: "#193661",
  midNavy: "#20447a",
  grey: "#c5cbd3",
  darkPanel: "#1e2a3a",
  white: "#ffffff",
  black: "#000000",
};

export const CARD = { width: 1080, height: 1350 };

const require = createRequire(import.meta.url);
const fontFile = (w: 400 | 700) => require.resolve(`@fontsource/dm-sans/files/dm-sans-latin-${w}-normal.woff`);
let fonts: { name: string; data: Buffer; weight: 400 | 700; style: "normal" }[] | null = null;
function loadFonts() {
  fonts ??= ([400, 700] as const).map((w) => ({ name: "DM Sans", data: fs.readFileSync(fontFile(w)), weight: w, style: "normal" as const }));
  return fonts;
}

// Minimal element builder in the shape satori expects.
type Node = { type: string; props: Record<string, unknown> };
const h = (type: string, style: Record<string, unknown>, ...children: (Node | string | null | false)[]): Node => ({
  type,
  props: { style: { display: "flex", ...style }, children: children.filter(Boolean) },
});
const img = (src: string, style: Record<string, unknown>): Node => ({ type: "img", props: { src, style } });

export interface CardInput {
  template: "navy" | "light" | "photo";
  headline: string;
  priceOrNumber?: string | null;
  /** Small text under the rule, e.g. "Croxley Green · WhatsApp us". */
  detail?: string | null;
  /** PNG/JPEG file path for the photo template. */
  photoPath?: string | null;
  /** Logo files, if uploaded in settings. Without them a text wordmark is used. */
  logoLight?: string | null; // black-text variant, for white backgrounds
  logoDark?: string | null; // white-text variant, for navy backgrounds
}

const dataUri = (file: string) => {
  const ext = file.toLowerCase().endsWith(".png") ? "png" : "jpeg";
  return `data:image/${ext};base64,${fs.readFileSync(file).toString("base64")}`;
};

function logo(onDark: boolean, input: CardInput): Node {
  const file = onDark ? input.logoDark : input.logoLight;
  if (file && fs.existsSync(file)) return img(dataUri(file), { height: 72, objectFit: "contain" });
  return h(
    "div",
    { alignItems: "center", gap: 18 },
    h("div", { width: 56, height: 56, background: BRAND.orange }),
    h("div", { fontSize: 40, fontWeight: 700, color: onDark ? BRAND.white : BRAND.black }, "Technical Merritt"),
  );
}

const rule = () => h("div", { width: "100%", height: 10, background: BRAND.orange });

function headlineBlock(input: CardInput, color: string, size: number): Node {
  return h(
    "div",
    { flexDirection: "column", gap: 24 },
    h("div", { fontSize: size, fontWeight: 700, lineHeight: 1.05, color, letterSpacing: -1 }, input.headline),
    input.priceOrNumber ? h("div", { fontSize: size * 1.15, fontWeight: 700, color: BRAND.orange, lineHeight: 1 }, input.priceOrNumber) : null,
  );
}

function navy(input: CardInput): Node {
  return h(
    "div",
    { width: CARD.width, height: CARD.height, flexDirection: "column", background: BRAND.deepNavy, fontFamily: "DM Sans" },
    h("div", { flexGrow: 2, flexDirection: "column", justifyContent: "center", padding: "80px 80px 60px" }, headlineBlock(input, BRAND.white, 112)),
    rule(),
    h(
      "div",
      { flexGrow: 1, flexDirection: "column", justifyContent: "space-between", background: BRAND.darkPanel, padding: "48px 80px 64px" },
      h("div", { fontSize: 38, color: BRAND.grey, lineHeight: 1.3 }, input.detail ?? ""),
      logo(true, input),
    ),
  );
}

function light(input: CardInput): Node {
  return h(
    "div",
    { width: CARD.width, height: CARD.height, flexDirection: "column", background: BRAND.white, fontFamily: "DM Sans" },
    h(
      "div",
      { flexGrow: 1, flexDirection: "column", padding: 80 },
      h("div", { flexGrow: 1, flexDirection: "column", justifyContent: "center" }, headlineBlock(input, BRAND.deepNavy, 104)),
      rule(),
      h(
        "div",
        { flexDirection: "column", gap: 40, paddingTop: 44 },
        h("div", { fontSize: 38, color: BRAND.midNavy, lineHeight: 1.3 }, input.detail ?? ""),
        logo(false, input),
      ),
    ),
  );
}

function photo(input: CardInput): Node {
  return h(
    "div",
    { width: CARD.width, height: CARD.height, flexDirection: "column", background: BRAND.deepNavy, fontFamily: "DM Sans" },
    input.photoPath && fs.existsSync(input.photoPath)
      ? img(dataUri(input.photoPath), { width: CARD.width, height: 820, objectFit: "cover" })
      : h("div", { width: CARD.width, height: 820, background: BRAND.midNavy }),
    rule(),
    h(
      "div",
      { flexGrow: 1, flexDirection: "column", justifyContent: "space-between", padding: "44px 80px 56px" },
      headlineBlock(input, BRAND.white, 76),
      logo(true, input),
    ),
  );
}

export async function renderCard(input: CardInput): Promise<Buffer> {
  const tree = input.template === "light" ? light(input) : input.template === "photo" ? photo(input) : navy(input);
  const svg = await satori(tree as any, { width: CARD.width, height: CARD.height, fonts: loadFonts() });
  return new Resvg(svg, { fitTo: { mode: "width", value: CARD.width } }).render().asPng();
}
