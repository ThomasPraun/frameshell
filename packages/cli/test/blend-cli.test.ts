import { describe, expect, it } from "vitest";
import { parseTimelineCommand } from "../src/timeline-commands.js";

describe("clip set --blend", () => {
  it("sends the mode, and nothing when not given", () => {
    expect(parseTimelineCommand(["clip", "set", "c_a"], { blend: "screen" })!.params["blend"]).toBe("screen");
    expect(parseTimelineCommand(["clip", "set", "c_a"], { blend: "normal" })!.params["blend"]).toBe("normal");
    expect(parseTimelineCommand(["clip", "set", "c_a"], { opacity: "0.5" })!.params["blend"]).toBeUndefined();
  });
});
