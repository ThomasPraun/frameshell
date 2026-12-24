import { describe, expect, it } from "vitest";
import { trackSolo, withTrackSolo } from "../src/renderer/src/timeline/track-solo.js";

const view = { tracks: [{ id: "v1" }, { id: "a1", muted: true }, { id: "a2" }] };

describe("withTrackSolo", () => {
  it("plays the soloed tracks, muted or not, and silences the others", () => {
    expect(withTrackSolo(view, new Set(["a1"])).tracks).toEqual([{ id: "v1", muted: true }, { id: "a1" }, { id: "a2", muted: true }]);
    expect(withTrackSolo(view, new Set(["v1", "a2"])).tracks).toEqual([{ id: "v1" }, { id: "a1", muted: true }, { id: "a2" }]);
  });

  it("leaves the mix as it is with nothing soloed, or only a track that is gone", () => {
    expect(withTrackSolo(view, new Set())).toBe(view);
    expect(withTrackSolo(view, new Set(["gone"]))).toBe(view);
  });
});

describe("trackSolo", () => {
  it("adds and takes away tracks", () => {
    trackSolo.toggle("a1");
    trackSolo.toggle("a2");
    expect([...trackSolo.get()]).toEqual(["a1", "a2"]);
    trackSolo.toggle("a1");
    trackSolo.toggle("a2");
    expect(trackSolo.get().size).toBe(0);
  });
});
