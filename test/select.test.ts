import { describe, expect, it } from "vitest";
import { selectMix, type Candidate } from "../src/drafting/select.js";

const c = (id: number, source_type: Candidate["source_type"], score: number): Candidate => ({ id, source_type, score });

describe("selectMix", () => {
  it("always includes a job, something to sell and a tip when available", () => {
    const picked = selectMix([c(1, "ticket", 10), c(2, "ticket", 11), c(3, "ticket", 12), c(4, "offer", 4), c(5, "hook", 3)], 3);
    expect(picked.map((p) => p.id).sort()).toEqual([3, 4, 5]);
  });

  it("fills the rest by score", () => {
    const picked = selectMix([c(1, "ticket", 10), c(2, "photo", 12), c(3, "product", 8), c(4, "offer", 4), c(5, "hook", 3)], 4);
    expect(picked.map((p) => p.id)).toEqual([2, 3, 5, 1]);
  });

  it("clamps to 3–5 posts", () => {
    const many = Array.from({ length: 10 }, (_, i) => c(i, "ticket", i));
    expect(selectMix(many, 9)).toHaveLength(5);
    expect(selectMix(many, 1)).toHaveLength(3);
  });

  it("copes with a quiet week", () => {
    expect(selectMix([c(1, "offer", 4)], 4)).toHaveLength(1);
    expect(selectMix([], 4)).toHaveLength(0);
  });
});
