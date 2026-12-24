import { describe, expect, it } from "vitest";
import { createGenerationsFile, parseGenerationsFile } from "../src/index.js";

const hash = `sha256:${"a".repeat(64)}`;
const take = {
  asset: "assets/generated/opening/take-1.mp4", hash, provider: "fake", model: "big", prompt: "A cat", duration: 10, aspect: "16:9", resolution: null,
  references: [{ kind: "image", path: "assets/cat.png", hash }], requestId: "r1", cost: { amount: 0.8, currency: "USD" }, createdAt: "2026-12-24T12:00:00.000Z",
};
const file = (...takes: unknown[]) => ({ ...createGenerationsFile(), takes });

describe("generations.json", () => {
  it("takes a full record and an empty ledger", () => {
    expect(parseGenerationsFile(file(take))).toEqual({ ok: true, value: file(take) });
    expect(parseGenerationsFile({ schemaVersion: 1 }).ok).toBe(true);
  });

  it("refuses a take outside assets/generated and unknown fields, so no address slips in", () => {
    expect(parseGenerationsFile(file({ ...take, asset: "assets/cat.mp4" })).ok).toBe(false);
    expect(parseGenerationsFile(file({ ...take, url: "https://cdn.test/a" })).ok).toBe(false);
  });
});
