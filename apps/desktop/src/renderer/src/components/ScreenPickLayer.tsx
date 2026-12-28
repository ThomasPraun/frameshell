import { useRef, useState } from "react";
import { t } from "../i18n.js";
import { screenPicking } from "../preview/screen-pick.js";
import { sendClipEdit } from "./clip-edits.js";

/**
 * The surface over the preview while a green screen's colour is picked (ADR 0057): a click reads the colour of `clip`'s
 * source at that point of the frame at `time` and saves it as the clip's key. A point without a strong colour says so
 * and waits for another click; Esc leaves (`PreviewPanel`).
 */
export function ScreenPickLayer({ clip, timeline, time, onNotice }: { clip: string; timeline: string; time: number; onNotice: (text: string) => void }) {
  const [reading, setReading] = useState(false);
  const busy = useRef(false);
  const pick = async (x: number, y: number) => {
    if (busy.current) return;
    busy.current = true;
    setReading(true);
    try {
      const color = await window.frameshell.timeline.detectScreen(timeline, clip, time, { x, y });
      // Esc, or another clip selected meanwhile: the answer is no longer wanted.
      if (screenPicking.get() !== clip) return;
      if (color === null) return onNotice(t.preview.screenPickNone);
      await sendClipEdit({ op: "clip.set", args: { clip, chromaKey: { color } } }, { label: "Key out screen" });
      screenPicking.stop();
    } catch (error) {
      onNotice((error as Error).message);
    } finally {
      busy.current = false;
      setReading(false);
    }
  };
  return (
    <div
      className="preview-screen-pick"
      data-testid="screen-pick"
      data-reading={reading || undefined}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        const within = (value: number) => Math.min(1, Math.max(0, value));
        void pick(within((event.clientX - box.left) / box.width), within((event.clientY - box.top) / box.height));
      }}
    >
      <span className="preview-screen-pick-hint">{reading ? t.inspector.chromaKeyReading : t.preview.screenPick}</span>
    </div>
  );
}
