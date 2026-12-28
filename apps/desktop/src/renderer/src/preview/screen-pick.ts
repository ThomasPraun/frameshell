// Picking a green screen's colour on the picture (ADR 0057): the one clip whose screen the next click in the preview
// names, shared by the clip inspector (which starts it) and the preview (which shows that clip as filmed meanwhile).
import { useSyncExternalStore } from "react";

let clip: string | null = null;
const listeners = new Set<() => void>();

function set(next: string | null): void {
  if (next === clip) return;
  clip = next;
  for (const listener of listeners) listener();
}

/** The app's screen colour picking. */
export const screenPicking = {
  /** Clip whose screen colour is being picked; null when none is. */
  get: (): string | null => clip,
  /** Call `listener` on every change; returns how to stop. */
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  /** The next click on the preview gives the screen's colour of `id`. */
  start: (id: string): void => set(id),
  /** Back to the preview's own clicks. */
  stop: (): void => set(null),
};

/** Clip whose screen colour is being picked, re-rendering on change. */
export function useScreenPick(): string | null {
  return useSyncExternalStore(screenPicking.subscribe, screenPicking.get);
}
