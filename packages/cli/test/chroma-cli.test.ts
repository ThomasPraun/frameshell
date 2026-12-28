import type { DaemonConnection } from "@frameshell/protocol";
import { describe, expect, it } from "vitest";
import { executeTimeline, parseTimelineCommand } from "../src/timeline-commands.js";

// Chroma key (ADR 0057) from argv to the requests: `chroma detect` and `clip set --chroma-*`.
const found = { view: "current", proposal: null, timeline: "main", clip: "c_a", asset: "assets/a.mp4", at: 1, color: "#20a050", share: 0.93 };

function stub() {
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  const conn = {
    request: async (method: string, params: Record<string, unknown>) => {
      sent.push({ method, params: { ...params } });
      return method === "chroma.detect" ? found : { operation: { id: "op_1", tx: "tx_1", op: "clip.set" }, changes: { added: [], removed: [], changed: ["c_a"] }, warnings: [], revision: 2 };
    },
  } as unknown as DaemonConnection;
  return { conn, sent };
}

const set = (flags: Record<string, string | boolean>) => parseTimelineCommand(["clip", "set", "c_a"], flags)!;

describe("chroma detect", () => {
  it("sends the clip, time and point, and prints the colour with the command that keys it", async () => {
    const inv = parseTimelineCommand(["chroma", "detect", "c_a"], { at: "1.5", point: "0.1,0.2" })!;
    expect(inv).toMatchObject({ method: "chroma.detect", params: { clip: "c_a", at: 1.5, x: 0.1, y: 0.2 } });
    const text = await executeTimeline(stub().conn, parseTimelineCommand(["chroma", "detect", "c_a"], {})!, "/p", false);
    expect(text).toContain("#20a050  on 93% of the edges of assets/a.mp4");
    expect(text).toContain('frameshell clip set c_a --chroma-key "#20a050"');
  });

  it("refuses a point that is not two fractions", () => {
    for (const point of ["0.1", "0.1,2", "a,b", "0.1,", "0.1,0.2,0.3"]) expect(() => parseTimelineCommand(["chroma", "detect", "c_a"], { point }), point).toThrow(/--point/);
  });
});

describe("clip set --chroma-*", () => {
  it("sends only the numbers given, and null to clear", () => {
    expect(set({ "chroma-key": "#00B140", "chroma-softness": "0.4" }).params["chromaKey"]).toEqual({ color: "#00B140", softness: 0.4 });
    expect(set({ "chroma-tolerance": "0.7" }).params["chromaKey"]).toEqual({ tolerance: 0.7 });
    expect(set({ "clear-chroma-key": true }).params["chromaKey"]).toBeNull();
    expect(() => set({ "clear-chroma-key": true, "chroma-spill": "1" })).toThrow(/alone/);
    expect(() => set({ "chroma-key": "green" })).toThrow(/#rrggbb or auto/);
  });

  it("reads the colour off the clip first with auto", async () => {
    const { conn, sent } = stub();
    await executeTimeline(conn, set({ "chroma-key": "auto", "chroma-spill": "0.5" }), "/p", true);
    expect(sent.map((call) => call.method)).toEqual(["chroma.detect", "clip.set"]);
    expect(sent[1]!.params["chromaKey"]).toEqual({ spill: 0.5, color: "#20a050" });
  });
});
