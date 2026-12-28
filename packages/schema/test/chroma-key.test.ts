import { describe, expect, it } from "vitest";
import { CHROMA_KEY_LIMITS, ChromaKeySchema, MediaClipSchema, applyGradeTable, chromaKeyId, chromaKeyOf, chromaKeyTables, chromaKeyer, hexRgb, isKeyColor } from "../src/index.js";

// The one evaluator of a chroma key (ADR 0057), and the tables export and the preview both read.
const GREEN = "#00b140";
const keyOf = (fields: object = {}) => chromaKeyOf({ type: "media", chromaKey: { color: GREEN, ...fields } })!;
const at = (color: string, fields: object = {}) => chromaKeyer(keyOf(fields))(...hexRgb(color));

describe("chroma key", () => {
  it("clears the screen, its shadows and highlights, and keeps skin, greys and other hues as they are", () => {
    for (const screen of [GREEN, "#007a2c", "#30c868"]) expect(at(screen).alpha, screen).toBe(0);
    for (const kept of ["#c68642", "#ffdbac", "#5a3825", "#000000", "#ffffff", "#808080", "#d02020", "#2040c0", "#e8d020", "#207878", "#6b6b3a"]) {
      const { r, g, b, alpha } = at(kept);
      expect(alpha, kept).toBe(1);
      hexRgb(kept).forEach((value, c) => expect([r, g, b][c], kept).toBeCloseTo(value, 6));
    }
  });

  it("works the same on a blue screen", () => {
    const blue = chromaKeyer(keyOf({ color: "#0047bb" }));
    expect(blue(...hexRgb("#0047bb")).alpha).toBe(0);
    expect(blue(...hexRgb("#c68642")).alpha).toBe(1);
    expect(blue(...hexRgb("#208040")).alpha).toBe(1);
  });

  it("ramps between: tolerance moves the edge, softness widens it", () => {
    const rim = "#5a8a62";
    const alpha = at(rim).alpha;
    expect(alpha).toBeGreaterThan(0);
    expect(alpha).toBeLessThan(1);
    expect(at(rim, { tolerance: 0.5 }).alpha).toBeGreaterThan(alpha);
    expect(at(rim, { tolerance: 0.8 }).alpha).toBeLessThan(alpha);
    expect([0, 1]).toContain(at(rim, { softness: 0 }).alpha);
    // A grey stays opaque at the far end of every range.
    expect(at("#808080", { tolerance: CHROMA_KEY_LIMITS.tolerance.max, softness: 1 }).alpha).toBe(1);
  });

  it("takes the screen's tint off what stays, down to where it no longer stands out", () => {
    const [r, g, b] = hexRgb("#8fa890");
    const clean = at("#8fa890");
    expect([clean.r, clean.b]).toEqual([r, b]);
    expect(clean.g).toBeCloseTo(Math.max(r, b), 6);
    expect(at("#8fa890", { spill: 0 }).g).toBe(g);
  });

  it("leaves no green rim: an edge blended with the screen shows no greener than the person or the background", () => {
    const green = (rgb: readonly number[]) => rgb[1]! - Math.max(rgb[0]!, rgb[2]!);
    for (const screen of [GREEN, "#20a050", "#3a7d44"]) {
      const key = chromaKeyer(keyOf({ color: screen }));
      for (const person of ["#c68642", "#ffdbac", "#1c1410", "#f0f0f0", "#c02020"]) {
        for (let share = 0; share <= 1.0001; share += 0.05) {
          const [f, s] = [hexRgb(person), hexRgb(screen)];
          const edge = key(...(f.map((value, c) => value + (s[c]! - value) * share) as [number, number, number]));
          for (const behind of ["#f0f0f0", "#2040c0", "#101010"]) {
            // Skin averaged with a blue background is itself a little green, hence 4 % and not 0.
            const shown = [edge.r, edge.g, edge.b].map((value, c) => value * edge.alpha + hexRgb(behind)[c]! * (1 - edge.alpha));
            expect(green(shown), `${person} on ${screen}, ${share.toFixed(2)} screen, over ${behind}`).toBeLessThan(0.04);
          }
        }
      }
    }
  });

  it("keys any strong colour, a mix of two channels too", () => {
    const magenta = chromaKeyer(keyOf({ color: "#c020b0" }));
    expect(magenta(...hexRgb("#c020b0")).alpha).toBe(0);
    for (const kept of ["#c68642", "#208040", "#808080"]) expect(magenta(...hexRgb(kept)).alpha, kept).toBe(1);
  });

  it("gives tables that sample to the function: the colour left, the alpha as a grey", () => {
    const key = keyOf();
    const tables = chromaKeyTables(key);
    for (const color of [GREEN, "#c68642", "#5a8a62", "#808080", "#ffffff"]) {
      const pixel = hexRgb(color).map((v) => Math.round(v * 255)) as [number, number, number];
      const exact = chromaKeyer(key)(...hexRgb(color));
      const alpha = applyGradeTable(tables.alpha, pixel);
      expect(new Set(alpha).size).toBe(1);
      expect(Math.abs(alpha[0] - exact.alpha * 255), `alpha of ${color}`).toBeLessThanOrEqual(6);
      applyGradeTable(tables.color, pixel).forEach((value, c) => expect(Math.abs(value - [exact.r, exact.g, exact.b][c]! * 255), `colour of ${color}`).toBeLessThanOrEqual(3));
    }
  });

  it("is only a media clip's, with defaults filled in and one id per look", () => {
    expect(chromaKeyOf({ type: "media" })).toBeNull();
    expect(chromaKeyOf({ type: "hyperframes", chromaKey: { color: GREEN } })).toBeNull();
    expect(keyOf()).toEqual({ color: GREEN, tolerance: 0.6, softness: 0.25, spill: 1 });
    expect(chromaKeyId(keyOf({ color: "#00B140", spill: 1 }))).toBe(chromaKeyId(keyOf()));
  });

  it("refuses greys and colours that are not #rrggbb", () => {
    expect(isKeyColor("#808080")).toBe(false);
    expect(ChromaKeySchema.safeParse({ color: "#3a7d44" }).success).toBe(true);
    for (const color of ["#808080", "#000000", "green", "#0f0"]) expect(ChromaKeySchema.safeParse({ color }).success, color).toBe(false);
    expect(MediaClipSchema.safeParse({ id: "c_a", type: "media", asset: "assets/a.mp4", start: 0, in: 0, out: 1, chromaKey: {} }).success).toBe(false);
  });
});
