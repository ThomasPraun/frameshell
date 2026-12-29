// Export twin of a clip's blend mode (ADR 0059): `blendLevel` of @frameshell/schema as one `lut2` table per channel.
// blend.test.ts holds every pair of levels to the schema function.
import type { BlendMode, FrameSize } from "@frameshell/schema";

/** `lut2` expression of the level of `mode` for `x` (below) and `y` (above), both 0 to 255: the steps of `blendLevel`. */
export function blendExpression(mode: BlendMode): string {
  const [b, a] = ["(x/255)", "(y/255)"];
  const hard = (below: string, above: string) => `if(lte(${above},0.5),2*${above}*${below},1-2*(1-${above})*(1-${below}))`;
  const levels: Record<BlendMode, string> = {
    multiply: `${b}*${a}`,
    darken: `min(${b},${a})`,
    "color-burn": `if(gte(x,255),1,if(lte(y,0),0,1-min(1,(1-${b})/${a})))`,
    screen: `${b}+${a}-${b}*${a}`,
    lighten: `max(${b},${a})`,
    "color-dodge": `if(lte(x,0),0,if(gte(y,255),1,min(1,${b}/(1-${a}))))`,
    overlay: hard(a, b),
    "soft-light": `if(lte(${a},0.5),${b}-(1-2*${a})*${b}*(1-${b}),${b}+(2*${a}-1)*(if(lte(${b},0.25),((16*${b}-12)*${b}+4)*${b},sqrt(${b}))-${b}))`,
    "hard-light": hard(b, a),
    difference: `abs(${b}-${a})`,
  };
  return `floor(255*(${levels[mode]})+0.5)`;
}

/**
 * Pushes the lines that lay layer `[o<n>]` over `below` in `mode` and returns the start of the last one, an `overlay`
 * with no output label. The layer is first put on a clear frame of its own at `position`; its colours mixed with what
 * is below then cover it through the layer's own alpha, so opacity, fades and shapes act as on any layer. Mixed only on
 * the segment frames [`on[0]`, `on[1]`) the piece covers.
 */
export function blendedOver(
  below: string,
  mode: BlendMode,
  n: number,
  position: string,
  on: [number, number],
  frames: number,
  out: FrameSize & { rate: string },
  lines: string[],
): string {
  const level = blendExpression(mode);
  const enable = on[0] > 0 || on[1] < frames ? `:enable='between(n,${on[0]},${on[1] - 1})'` : "";
  lines.push(
    `color=c=black@0:s=${out.width}x${out.height}:r=${out.rate},format=rgba,trim=end_frame=${frames}[lv${n}]`,
    `[lv${n}][o${n}]overlay=${position}:eof_action=pass:format=rgb,format=rgba,split[lc${n}][la${n}]`,
    `[la${n}]alphaextract[lm${n}]`,
    `[lc${n}]format=gbrp[lt${n}]`,
    `[${below}]split[lk${n}][lb${n}]`,
    `[lb${n}]format=gbrp[lg${n}]`,
    `[lg${n}][lt${n}]lut2=c0='${level}':c1='${level}':c2='${level}'${enable},format=rgba[lx${n}]`,
    `[lx${n}][lm${n}]alphamerge[ly${n}]`,
  );
  return `[lk${n}][ly${n}]overlay=0:0:eof_action=pass:format=auto`;
}
