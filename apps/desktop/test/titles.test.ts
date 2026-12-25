import type { TimelineView } from "@frameshell/protocol";
import { describe, expect, it } from "vitest";
import { type TitleDeps, addTitle, overlayTrack } from "../src/main/titles.js";

// Seam under test (`main/titles.ts`): what the Text button asks the daemon for, against a recording stand-in.

const clip = (id: string, start: number, end: number) => ({ id, type: "media", start, end });
const track = (id: string, clips: TimelineView["tracks"][number]["clips"] = [], kind: "video" | "audio" = "video") => ({ id, kind, name: null, follows: null, clips });
const view = (tracks: TimelineView["tracks"]): TimelineView => ({ timeline: "main", path: "timelines/main.json", revision: 1, fps: 30, duration: 10, tracks, problems: [] });

function harness(tracks: TimelineView["tracks"], options: { installed?: boolean; trust?: string; taken?: string[]; refuse?: boolean } = {}) {
  const calls: [string, Record<string, unknown>][] = [];
  const request = (async (method: string, params: Record<string, unknown>) => {
    calls.push([method, params]);
    if (method === "plugin.catalog") {
      return { trust: options.trust ?? "trusted", plugins: [{ name: "@frameshell/hyperframes", installed: options.installed ?? true }] };
    }
    if (method === "plugin.run") return { data: { source: `compositions/hyperframes/${(params["args"] as string[])[0]}/index.html`, duration: 4 } };
    if (method === "timeline.show") return view(tracks);
    if (method === "track.add") return { changes: { added: ["t_new"] } };
    if (method === "clip.add") {
      if (options.refuse) throw new Error("refused");
      return { changes: { added: ["c_new"] } };
    }
    return {};
  }) as unknown as TitleDeps["request"];
  const deps: TitleDeps = { request, alone: (work) => work(), trackName: "Text", exists: (path) => options.taken?.includes(path) ?? false };
  return { deps, methods: () => calls.map(([method]) => method), params: (method: string) => calls.find(([name]) => name === method)?.[1] };
}

describe("addTitle", () => {
  it("makes the composition from a template and puts it on a new track over footage, as one step", async () => {
    const { deps, methods, params } = harness([track("v1", [clip("c_a", 0, 10)])]);
    expect(await addTitle("/p", "main", "lower-third", 2, ["Ana", "Cook"], deps)).toEqual({ clip: "c_new" });
    expect(methods()).toEqual(["plugin.catalog", "plugin.run", "tx.begin", "timeline.show", "track.add", "clip.add", "tx.commit"]);
    expect(params("plugin.run")).toMatchObject({ plugin: "hyperframes", command: "new", args: ["lower-third-1", "--template", "lower-third"] });
    expect(params("clip.add")).toMatchObject({ track: "t_new", start: 2, duration: 4, type: "hyperframes", props: { name: "Ana", role: "Cook" } });
  });

  it("takes the next free name", async () => {
    const { deps, params } = harness([], { taken: ["compositions/hyperframes/word-1", "compositions/hyperframes/word-2"] });
    await addTitle("/p", "main", "word", 0, ["HI"], deps);
    expect(params("plugin.run")).toMatchObject({ args: ["word-3", "--template", "big-word"] });
  });

  it("says what is missing and changes nothing without a trusted plugin", async () => {
    const absent = harness([], { installed: false });
    expect(await addTitle("/p", "main", "headline", 0, ["Hi"], absent.deps)).toEqual({ needs: "install" });
    const untrusted = harness([], { trust: "untrusted" });
    expect(await addTitle("/p", "main", "headline", 0, ["Hi"], untrusted.deps)).toEqual({ needs: "trust" });
    expect([...absent.methods(), ...untrusted.methods()]).toEqual(["plugin.catalog", "plugin.catalog"]);
  });

  it("takes the new track back when the clip is refused", async () => {
    const { deps, methods } = harness([track("v1")], { refuse: true });
    await expect(addTitle("/p", "main", "word", 0, ["HI"], deps)).rejects.toThrow("refused");
    expect(methods().at(-1)).toBe("tx.abort");
  });
});

describe("overlayTrack", () => {
  it("is the top video track when it is over another and free", () => {
    const below = track("v1", [clip("c_a", 0, 10)]);
    expect(overlayTrack(view([below]), 20, 4)).toBeNull();
    expect(overlayTrack(view([below, track("v2", [clip("c_t", 0, 2)]), track("a1", [], "audio")]), 2, 4)).toBe("v2");
    expect(overlayTrack(view([below, track("v2", [clip("c_t", 5, 8)])]), 2, 4)).toBeNull();
    expect(overlayTrack(view([below, { ...track("v2"), behind: "v1" }]), 2, 4)).toBeNull();
  });
});
