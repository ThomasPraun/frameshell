import { describe, expect, it } from "vitest";
import type { ProposalChange } from "../src/shared/api.js";
import {
  INITIAL_REVIEW,
  type ReviewState,
  afterEdit,
  applyEvent,
  barOf,
  configLines,
  requirementLines,
  styleLines,
  dismissStale,
  turnedOff,
  readStatus,
  viewOf,
  whoOf,
  withSide,
} from "../src/renderer/src/review/model.js";

const change = (state: ProposalChange["state"], extra: Partial<ProposalChange> = {}): { proposal: ProposalChange } => ({
  proposal: { tx: "tx_1", label: "Remove silences", author: "agent:claude:term-1", state, operations: 2, timelines: ["main"], config: [], conflicts: [], ...extra },
});

const ready: ReviewState = applyEvent(applyEvent(INITIAL_REVIEW, change("building")), change("ready"));

describe("review state", () => {
  it("shows a building proposal on Before and Accept-less, then After once it is ready", () => {
    const building = applyEvent(INITIAL_REVIEW, change("building"));
    expect(building.side).toBe("before");
    expect(barOf(building)).toMatchObject({ kind: "building" });
    expect(viewOf(building)).toBeUndefined();
    expect(barOf(ready)).toMatchObject({ kind: "ready", side: "after" });
    expect(viewOf(ready)).toBe("proposal");
  });

  it("keeps the side the person picked while the proposal only changes", () => {
    const before = withSide(ready, "before");
    expect(applyEvent(before, change("ready", { operations: 3 })).side).toBe("before");
    expect(applyEvent(before, change("ready"))).toMatchObject({ side: "before", proposal: { operations: 2 } });
  });

  it("starts on After when an already open ready proposal is found", () => {
    const opened = readStatus(INITIAL_REVIEW, {
      enabled: true,
      proposal: { tx: "tx_1", label: null, author: "cli:term-1", state: "ready", operations: 1, timelines: ["main"], config: [], openedAt: "", ageMs: 0 },
    });
    expect(opened).toMatchObject({ enabled: true, side: "after" });
  });

  it("lists the formats a proposal adds, removes or resizes (ADR 0036)", () => {
    const config = [
      { doc: "project" as const, key: "format:1x1", before: { id: "1x1", width: 1080, height: 1080, index: 1 }, after: null },
      { doc: "project" as const, key: "format:9x16", before: null, after: { id: "9x16", width: 1080, height: 1920, index: 1 } },
      { doc: "project" as const, key: "format:web", before: { id: "web", width: 1600, height: 900, index: 2 }, after: { id: "web", width: 1280, height: 720, index: 2 } },
    ];
    const open = applyEvent(INITIAL_REVIEW, change("ready", { timelines: [], operations: 3, config })).proposal!;
    expect(configLines(open)).toEqual([
      { kind: "removed", id: "1x1" },
      { kind: "added", id: "9x16", size: "1080x1920" },
      { kind: "resized", id: "web", from: "1600x900", to: "1280x720" },
    ]);
    expect(configLines(ready.proposal!)).toEqual([]);
  });

  it("lists the style values a proposal sets, changes or clears (ADR 0036)", () => {
    const config = [
      { doc: "style" as const, key: "style:colors.accent", before: "#1A1A1A", after: "#FF5A00" },
      { doc: "style" as const, key: "style:notes", before: null, after: ["short", "plain"] },
      { doc: "style" as const, key: "style:type.scale", before: 1.2, after: null },
      { doc: "project" as const, key: "format:9x16", before: null, after: { id: "9x16", width: 1080, height: 1920, index: 1 } },
    ];
    const open = applyEvent(INITIAL_REVIEW, change("ready", { timelines: [], operations: 3, config })).proposal!;
    expect(styleLines(open)).toEqual([
      { path: "colors.accent", from: "#1A1A1A", to: "#FF5A00" },
      { path: "notes", from: null, to: "short, plain" },
      { path: "type.scale", from: "1.2", to: null },
    ]);
    expect(requirementLines(open)).toEqual([]);
  });

  it("lists the requirements a proposal sets, changes, clears or waives (#457)", () => {
    const config = [
      { doc: "requirements" as const, key: "requirements:film.maxSeconds", before: 30, after: 20 },
      { doc: "requirements" as const, key: "requirements:film.endCard", before: null, after: { minSeconds: 2 } },
      { doc: "requirements" as const, key: "requirements:captions.minSize", before: 0.026, after: null },
      { doc: "requirements" as const, key: "requirements:fail", before: null, after: ["static", "reading"] },
      { doc: "requirements" as const, key: "requirements:clip:c_1.staysInFrame", before: null, after: true },
      { doc: "requirements" as const, key: "requirements:waiver:static:c_1", before: null, after: "the hold is the joke" },
      { doc: "style" as const, key: "style:notes", before: null, after: "plain" },
    ];
    const open = applyEvent(INITIAL_REVIEW, change("ready", { timelines: [], operations: 6, config })).proposal!;
    expect(requirementLines(open)).toEqual([
      { path: "film.maxSeconds", from: "30", to: "20" },
      { path: "film.endCard", from: null, to: '{"minSeconds":2}' },
      { path: "captions.minSize", from: "0.026", to: null },
      { path: "fail", from: null, to: "static, reading" },
      { path: "clip:c_1.staysInFrame", from: null, to: "true" },
      { path: "waiver:static:c_1", from: null, to: "the hold is the joke" },
    ]);
    expect(styleLines(open)).toEqual([{ path: "notes", from: null, to: "plain" }]);
  });

  it("returns to Before and drops the bar when the proposal is accepted, rejected or aborted", () => {
    for (const state of ["accepted", "rejected", "aborted"] as const) {
      const closed = applyEvent(ready, change(state));
      expect(closed).toMatchObject({ proposal: null, stale: null, side: "before" });
      expect(barOf(closed)).toBeNull();
    }
  });

  it("keeps a stale notice with the shared ids until dismissed", () => {
    const stale = applyEvent(ready, change("stale", { conflicts: ["c_two"] }));
    expect(stale.side).toBe("before");
    expect(barOf(stale)).toEqual({ kind: "stale", notice: expect.objectContaining({ tx: "tx_1", conflicts: ["c_two"] }) });
    expect(barOf(dismissStale(stale))).toBeNull();
  });

  it("replaces the stale notice with the next proposal", () => {
    const stale = applyEvent(ready, change("stale"));
    expect(barOf(applyEvent(stale, change("building", { tx: "tx_2" })))).toMatchObject({ kind: "building" });
  });

  it("ignores the closing of a proposal that is not the open one", () => {
    expect(applyEvent(ready, change("rejected", { tx: "tx_0" }))).toBe(ready);
  });

  it("returns to Before on the person's edit, only from After", () => {
    expect(afterEdit(ready).side).toBe("before");
    const before = withSide(ready, "before");
    expect(afterEdit(before)).toBe(before);
  });

  it("follows the switch, and cannot pick a side with no proposal", () => {
    expect(applyEvent(INITIAL_REVIEW, { enabled: true }).enabled).toBe(true);
    expect(withSide(INITIAL_REVIEW, "after")).toBe(INITIAL_REVIEW);
  });

  it("names the proposer by the agent's own label", () => {
    expect(whoOf("agent:claude:term-1")).toBe("claude");
    expect(whoOf("cli:term-1")).toBe("Terminal");
    expect(whoOf("file")).toBe("File");
  });
});

describe("idle bar and switching off (#824)", () => {
  const on: ReviewState = { ...INITIAL_REVIEW, enabled: true };

  it("keeps the project window's slot while review mode is on and nothing waits", () => {
    expect(barOf(on, true)).toEqual({ kind: "idle" });
    expect(barOf(on)).toBeNull();
    expect(barOf(INITIAL_REVIEW, true)).toBeNull();
  });

  it("lets a proposal or a stale notice take the slot", () => {
    expect(barOf({ ...ready, enabled: true }, true)).toMatchObject({ kind: "ready" });
    const stale = applyEvent({ ...ready, enabled: true }, change("stale", { conflicts: ["c_two"] }));
    expect(barOf(stale, true)).toMatchObject({ kind: "stale" });
    expect(barOf(dismissStale(stale), true)).toEqual({ kind: "idle" });
  });

  it("tells only an on-to-off change", () => {
    expect(turnedOff(on, applyEvent(on, { enabled: false }))).toBe(true);
    expect(turnedOff(INITIAL_REVIEW, on)).toBe(false);
    expect(turnedOff(INITIAL_REVIEW, INITIAL_REVIEW)).toBe(false);
  });
});
