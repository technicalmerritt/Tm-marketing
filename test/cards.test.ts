import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderCard, CARD } from "../src/cards/render.js";

const pngSize = (buf: Buffer) => ({ width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) });

describe("renderCard", () => {
  for (const template of ["navy", "light", "photo"] as const) {
    it(`renders the ${template} template at 1080x1350`, async () => {
      const png = await renderCard({ template, headline: "Laptop back in a day", priceOrNumber: "£149.99", detail: "Croxley Green" });
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      expect(pngSize(png)).toEqual({ width: CARD.width, height: CARD.height });
      if (process.env.CARD_PREVIEW_DIR) fs.writeFileSync(path.join(process.env.CARD_PREVIEW_DIR, `${template}.png`), png);
    }, 20_000);
  }

  it("falls back to a plain band when the photo file is missing", async () => {
    const png = await renderCard({ template: "photo", headline: "Fan cleaned out", photoPath: path.join(os.tmpdir(), "nope.jpg") });
    expect(pngSize(png).height).toBe(CARD.height);
  }, 20_000);
});
