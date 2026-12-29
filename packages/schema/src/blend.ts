// Blend modes of clips on upper video tracks (ADR 0059): how a clip's colours mix with the picture below it. The
// formulas are the W3C ones (Compositing and Blending Level 1), which the preview's canvas draws by itself; the export
// twin is `blendExpression` in packages/core/src/export/blend.ts, held to this one level by level.

/** Blend modes a clip can have; a clip without one covers what is below it. Darkening ones first, then lightening, then contrast. */
export const BLEND_MODES = ["multiply", "darken", "color-burn", "screen", "lighten", "color-dodge", "overlay", "soft-light", "hard-light", "difference"] as const;

/** One of {@link BLEND_MODES}; the names are also the canvas `globalCompositeOperation` of each. */
export type BlendMode = (typeof BLEND_MODES)[number];

/**
 * One channel (0 to 1) of an opaque pixel `above` in `mode` over an opaque one `below`. A see-through pixel is that
 * result laid over `below` with its alpha.
 */
export function blendLevel(mode: BlendMode, below: number, above: number): number {
  switch (mode) {
    case "multiply":
      return below * above;
    case "darken":
      return Math.min(below, above);
    case "color-burn":
      return below >= 1 ? 1 : above <= 0 ? 0 : 1 - Math.min(1, (1 - below) / above);
    case "screen":
      return below + above - below * above;
    case "lighten":
      return Math.max(below, above);
    case "color-dodge":
      return below <= 0 ? 0 : above >= 1 ? 1 : Math.min(1, below / (1 - above));
    case "overlay":
      return blendLevel("hard-light", above, below);
    case "soft-light": {
      if (above <= 0.5) return below - (1 - 2 * above) * below * (1 - below);
      const lifted = below <= 0.25 ? ((16 * below - 12) * below + 4) * below : Math.sqrt(below);
      return below + (2 * above - 1) * (lifted - below);
    }
    case "hard-light":
      return above <= 0.5 ? 2 * above * below : 1 - 2 * (1 - above) * (1 - below);
    case "difference":
      return Math.abs(below - above);
  }
}

/** The blend mode `clip` is drawn with, or null: media and generated clips only, and only a mode this version knows. */
export function blendOf(clip: { type: string; blend?: unknown }): BlendMode | null {
  if (clip.type === "timeline" || clip.type === "shot") return null;
  return (BLEND_MODES as readonly unknown[]).includes(clip.blend) ? (clip.blend as BlendMode) : null;
}
