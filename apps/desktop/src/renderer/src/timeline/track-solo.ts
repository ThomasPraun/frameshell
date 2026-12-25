// Tracks the person listens to alone (the headphones of a track header). Preview only: the timeline keeps its own
// mutes, nothing is written or journaled, and an export plays every track.
import { useSyncExternalStore } from "react";
import { withSound } from "../audition/model.js";

const NONE: ReadonlySet<string> = new Set();
let solo: ReadonlySet<string> = NONE;
const listeners = new Set<() => void>();

/** The window's soloed track ids. */
export const trackSolo = {
  get: (): ReadonlySet<string> => solo,
  /** Listen to `track` alone, together with the ones already soloed, or stop. */
  toggle(track: string): void {
    const next = new Set(solo);
    if (!next.delete(track)) next.add(track);
    solo = next.size > 0 ? next : NONE;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/** {@link trackSolo}'s ids; re-renders when they change. */
export function useTrackSolo(): ReadonlySet<string> {
  return useSyncExternalStore(trackSolo.subscribe, trackSolo.get);
}

/** `view` as heard with `solo`: those tracks play, muted or not, and every other one is silent. Ids it lacks count for nothing. */
export function withTrackSolo<View extends { tracks: readonly { id: string; muted?: boolean | undefined }[] }>(view: View, solo: ReadonlySet<string>): View {
  return view.tracks.some((track) => solo.has(track.id)) ? withSound(view, (track) => solo.has(track.id)) : view;
}
