import type { HistoryTransaction } from "@frameshell/protocol";
import { describe, expect, it, vi } from "vitest";
import {
  abortedTransactions,
  authorOf,
  changesConfig,
  entryTitles,
  historySelection,
  labelText,
  newestFirst,
  transactionTitle,
  undoneTitle,
  warningsOf,
} from "../src/renderer/src/history/model.js";

// Seam under test: the History panel's pure model (what rows say, what a click selects).

const op = (id: string, name: string, args: Record<string, unknown> = {}) => ({
  id,
  op: name,
  args,
  author: "ui",
  at: "2026-09-30T10:00:00.000Z",
  revisionBefore: 0,
  revision: 1,
  touched: [],
});

const tx = (id: string, label: string | null, ops: ReturnType<typeof op>[], author = "ui"): HistoryTransaction => ({
  tx: id,
  label,
  author,
  at: "2026-09-30T10:00:00.000Z",
  operations: ops,
});

describe("history rows", () => {
  it("names authors by who they are, keeping the session or plugin name", () => {
    expect(authorOf("ui")).toEqual({ kind: "ui", name: "You", detail: null });
    expect(authorOf("cli:term-1a2b")).toEqual({ kind: "cli", name: "Terminal", detail: "term-1a2b" });
    expect(authorOf("cli")).toEqual({ kind: "cli", name: "Terminal", detail: null });
    expect(authorOf("file")).toEqual({ kind: "file", name: "File", detail: null });
    expect(authorOf("plugin:titles")).toEqual({ kind: "plugin", name: "Plugin", detail: "titles" });
  });

  it("names an agent CLI's operations by the agent, keeping its terminal session", () => {
    expect(authorOf("agent:claude:term-1a2b")).toEqual({ kind: "agent", name: "agent: claude", detail: "term-1a2b" });
    expect(authorOf("agent:codex")).toEqual({ kind: "agent", name: "agent: codex", detail: null });
  });

  it("titles a transaction by its label, else by what its operations did", () => {
    expect(transactionTitle(tx("tx_00000001", "remove silences", [op("op_1", "cut")]))).toBe("remove silences");
    expect(transactionTitle(tx("tx_00000002", null, [op("op_1", "clip.move")]))).toBe("Move");
    expect(transactionTitle(tx("tx_00000003", null, [op("op_1", "cut"), op("op_2", "cut"), op("op_3", "clip.trim")]))).toBe(
      "Ripple delete ×2, trim",
    );
    expect(transactionTitle(tx("tx_00000004", null, [op("op_1", "revert", { target: "tx_00000002" })]))).toBe("Revert an earlier change");
    expect(transactionTitle(tx("tx_00000005", null, [op("op_1", "timeline.patch")], "file"))).toBe("Direct edit");
    expect(transactionTitle(tx("tx_00000006", null, [op("op_1", "track.rename")]))).toBe("track.rename");
    expect(transactionTitle(tx("tx_00000007", null, [op("op_1", "shot.set"), op("op_2", "multicam.angle"), op("op_3", "multicam.offset")]))).toBe(
      "Change shot, change angle, sync angle",
    );
  });

  it("lists newest first, keeping a transaction split by others' operations as separate rows", () => {
    const runs = [tx("tx_0000000a", null, []), tx("tx_0000000b", null, []), tx("tx_0000000a", null, [])];
    expect(newestFirst(runs).map((row) => row.key)).toEqual(["tx_0000000a#2", "tx_0000000b#1", "tx_0000000a#0"]);
  });
});

describe("historySelection", () => {
  const place = (start: number, end: number | null) => ({ track: "v1", start, end });

  it("selects the clips the entry left on the timeline, revealing the first", () => {
    const diff = [
      { clip: "c_gone", change: "removed" as const, before: place(0, 2), after: null },
      { clip: "c_moved", change: "moved" as const, before: place(4, 6), after: place(8, 10) },
      { clip: "c_later", change: "added" as const, before: null, after: place(12, 14) },
    ];
    // c_later was removed again since: not on the timeline, not selected.
    expect(historySelection(diff, new Set(["c_moved", "c_other"]))).toEqual({
      clips: ["c_moved"],
      reveal: { clip: "c_moved", place: place(8, 10) },
    });
  });

  it("reveals where a clip was removed when the entry left nothing on the timeline", () => {
    const diff = [{ clip: "c_gone", change: "removed" as const, before: place(3, 5), after: null }];
    expect(historySelection(diff, new Set())).toEqual({ clips: [], reveal: { clip: "c_gone", place: place(3, 5) } });
    expect(historySelection([], new Set())).toEqual({ clips: [], reveal: null });
  });
});

describe("abortedTransactions", () => {
  it("finds transactions whose own revert undid them, in any of their rows, and nothing else", () => {
    const transactions = [
      tx("tx_kept", null, [op("op_1", "clip.move")]),
      tx("tx_abort", "try", [op("op_2", "clip.move")]),
      tx("tx_other", null, [op("op_3", "revert", { target: "tx_kept" })]),
      // Interleaved: the aborted transaction's later run holds its revert.
      tx("tx_abort", "try", [op("op_4", "revert", { target: "tx_abort" })]),
    ];
    expect(abortedTransactions(transactions)).toEqual(new Set(["tx_abort"]));
    expect(abortedTransactions([])).toEqual(new Set());
  });
});

describe("changesConfig", () => {
  it("marks a transaction with a project-config operation, titled by its verb", () => {
    const format = { ...op("op_5", "format.add", { id: "9x16" }), doc: "project" as const, touched: ["format:9x16"] };
    const mixed: HistoryTransaction = { ...tx("tx_mixed", null, [op("op_6", "clip.move")]), operations: [op("op_6", "clip.move"), format] };
    expect(changesConfig(mixed)).toBe(true);
    expect(changesConfig(tx("tx_clip", null, [op("op_7", "clip.move")]))).toBe(false);
    expect(transactionTitle(mixed)).toBe("Move, add format");
  });
});

describe("warningsOf", () => {
  it("collects what a transaction's operations warned, in order and once each (#829)", () => {
    const left = "the group's shots do not use the effects on t_v: c_a (grade).";
    const warned: HistoryTransaction = {
      ...tx("tx_w", null, []),
      operations: [
        { ...op("op_1", "multicam.create"), warnings: [left, "subtitle track t_s follows t_v, not the group."] },
        op("op_2", "clip.move"),
        { ...op("op_3", "clip.set"), warnings: [left] },
      ],
    };
    expect(warningsOf(warned)).toEqual([left, "subtitle track t_s follows t_v, not the group."]);
    expect(warningsOf(tx("tx_quiet", null, [op("op_4", "clip.move")]))).toEqual([]);
  });
});

// #748: the app's journal labels are English (agents read them); the UI shows them in its language.
describe("labelText and entry titles", () => {
  it("keeps English labels and any agent's label as written", () => {
    expect(labelText("Move clip")).toBe("Move clip");
    expect(labelText("Ripple trim 3 clips")).toBe("Ripple trim 3 clips");
    expect(labelText("tighten intro")).toBe("tighten intro");
    expect(labelText("toString")).toBe("toString");
  });

  it("names a revert by the title of what it undid", () => {
    const list = [tx("tx_00000001", "Move clip", [op("op_1", "clip.move")]), tx("tx_00000002", null, [op("op_2", "revert", { target: "tx_00000001" })])];
    const titleOf = entryTitles(list);
    expect(titleOf("tx_00000002")).toBe("Revert “Move clip”");
    expect(titleOf("op_2")).toBe("Revert “Move clip”");
    expect(undoneTitle(list, "tx_00000001")).toBe("Move clip");
    // A redo reverts the undo: it brings back the edit at the end of the chain.
    expect(undoneTitle(list, "tx_00000002")).toBe("Move clip");
    expect(undoneTitle(list, "tx_99")).toBeNull();
  });

  it("shows the app's labels in Spanish in a Spanish window", async () => {
    vi.resetModules();
    vi.stubGlobal("window", { frameshell: { lang: "es" } });
    try {
      const spanish = await import("../src/renderer/src/history/model.js");
      expect(spanish.labelText("Move clip")).toBe("Mover clip");
      expect(spanish.labelText("Ripple trim 3 clips")).toBe("Recortar y cerrar hueco 3 clips");
      expect(spanish.labelText("Delete 2 tracks")).toBe("Eliminar 2 pistas");
      expect(spanish.labelText("Add layer")).toBe("Añadir capa");
      expect(spanish.labelText("Apply look")).toBe("Aplicar look");
      expect(spanish.labelText("Cut to Ana")).toBe("Cortar a Ana");
      expect(spanish.labelText("Cut to angles")).toBe("Cortar a los ángulos");
      expect(spanish.labelText("tighten intro")).toBe("tighten intro");
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
