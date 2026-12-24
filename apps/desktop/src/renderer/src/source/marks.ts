// In and out points marked on a source video or sound before it goes on the timeline: kept per file while the app is open.
import { useSyncExternalStore } from "react";

/** Source seconds marked on a file; null where the file's own edge is meant. */
export interface SourceMarks {
  in: number | null;
  out: number | null;
}

/** Source seconds of a file to place, as `clip.add` takes them. */
export interface SourceRange {
  in: number;
  out: number;
}

const NONE: SourceMarks = { in: null, out: null };

/** Set the `edge` mark at `time`; the other mark goes when it no longer leaves a stretch between them. */
export function setMark(marks: SourceMarks, edge: "in" | "out", time: number): SourceMarks {
  if (edge === "in") return { in: time, out: marks.out !== null && marks.out <= time ? null : marks.out };
  return { in: marks.in !== null && marks.in >= time ? null : marks.in, out: time };
}

/** The stretch `marks` leave of a file of `duration` seconds; null when nothing is marked. */
export function rangeOf(marks: SourceMarks, duration: number): SourceRange | null {
  if (marks.in === null && marks.out === null) return null;
  const range = { in: Math.max(0, marks.in ?? 0), out: Math.min(duration, marks.out ?? duration) };
  return range.out > range.in ? range : null;
}

let byPath: ReadonlyMap<string, SourceMarks> = new Map();
const listeners = new Set<() => void>();

/** Marks of project-relative `path`. */
export function marksOf(path: string): SourceMarks {
  return byPath.get(path) ?? NONE;
}

/** Keep `marks` for `path`. */
export function keepMarks(path: string, marks: SourceMarks): void {
  const next = new Map(byPath);
  if (marks.in === null && marks.out === null) next.delete(path);
  else next.set(path, marks);
  byPath = next;
  for (const listener of listeners) listener();
}

/** Every file's marks; re-renders the caller when one changes. */
export function useSourceMarks(): ReadonlyMap<string, SourceMarks> {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => byPath,
  );
}
