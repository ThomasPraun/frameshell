import type { AssetInfo } from "@frameshell/protocol";
import { describe, expect, it } from "vitest";
import { rangeOf, setMark } from "../src/renderer/src/source/marks.js";
import { formatLength, mediaItems } from "../src/renderer/src/source/media-list.js";

const NONE = { in: null, out: null };

describe("source marks", () => {
  it("one mark reaches to the file's own edge; none is no range", () => {
    expect(rangeOf(NONE, 10)).toBeNull();
    expect(rangeOf(setMark(NONE, "in", 4), 10)).toEqual({ in: 4, out: 10 });
    expect(rangeOf(setMark(NONE, "out", 4), 10)).toEqual({ in: 0, out: 4 });
  });

  it("a mark past the other drops the other", () => {
    expect(setMark({ in: 2, out: 5 }, "in", 6)).toEqual({ in: 6, out: null });
    expect(setMark({ in: 2, out: 5 }, "out", 1)).toEqual({ in: null, out: 1 });
    expect(setMark({ in: 2, out: 5 }, "in", 3)).toEqual({ in: 3, out: 5 });
  });
});

describe("media list", () => {
  it("keeps what can be a clip, by file name, numbers in order", () => {
    const asset = (path: string, kind = "media") => ({ path, kind }) as AssetInfo;
    const assets = [asset("assets/take-10.mp4"), asset("assets/b/take-2.mp4"), asset("assets/brand.ttf", "font"), asset("assets/Song.wav")];
    expect(mediaItems(assets, "").map((item) => item.path)).toEqual(["assets/Song.wav", "assets/b/take-2.mp4", "assets/take-10.mp4"]);
    expect(mediaItems(assets, " song ").map((item) => item.path)).toEqual(["assets/Song.wav"]);
  });

  it("writes lengths as people read them", () => {
    expect([4.26, 75, 3725].map(formatLength)).toEqual(["4.2 s", "1:15", "1:02:05"]);
  });
});
