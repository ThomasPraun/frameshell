import { CHROMA_KEY_LIMITS, type ResolvedChromaKey } from "@frameshell/schema/chroma-key";
import { useEffect, useRef, useState } from "react";
import type { EditOptions, TimelineEdit } from "../../../shared/api.js";
import { t } from "../i18n.js";
import { screenPicking, useScreenPick } from "../preview/screen-pick.js";
import { transport } from "../preview/transport.js";
import { SELECTION_TIMELINE } from "../selection.js";
import { ReleaseSlider } from "./ReleaseSlider.js";

const SLIDERS = ["tolerance", "softness", "spill"] as const;
const SLIDER_TEXT: Record<(typeof SLIDERS)[number], () => { label: string; title: string }> = {
  tolerance: () => ({ label: t.inspector.chromaKeyTolerance, title: t.inspector.chromaKeyToleranceTitle }),
  softness: () => ({ label: t.inspector.chromaKeySoftness, title: t.inspector.chromaKeySoftnessTitle }),
  spill: () => ({ label: t.inspector.chromaKeySpill, title: t.inspector.chromaKeySpillTitle }),
};

/**
 * A media clip's chroma key (ADR 0057): a switch that reads the screen's colour off the picture's edges and keys it out,
 * or asks for a click on the picture when it finds none; the colour, "Pick on picture", and a slider for each number.
 * Every change is one `clip.set` of what changed. The key belongs to the clip, never to a format.
 */
export function ChromaKeyControl({
  clip,
  chromaKey,
  at,
  inFormat,
  onSend,
  onError,
}: {
  clip: string;
  chromaKey: ResolvedChromaKey | null;
  /** Playhead second when it is on the clip: the frame read; null reads the clip's middle. */
  at: number | null;
  /** The preview shows a format other than the primary, where a point cannot be picked. */
  inFormat: boolean;
  onSend: (edit: TimelineEdit, options?: EditOptions) => void;
  onError: (message: string | null) => void;
}) {
  const picking = useScreenPick() === clip;
  const [reading, setReading] = useState(false);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const send = (value: Record<string, unknown> | null, label: string) => onSend({ op: "clip.set", args: { clip, chromaKey: value } }, { label });
  const pick = () => {
    transport.pause();
    // The picture under the click must be the clip's.
    if (at === null) return;
    screenPicking.start(clip);
  };
  const turnOn = async () => {
    onError(null);
    setReading(true);
    try {
      const color = await window.frameshell.timeline.detectScreen(SELECTION_TIMELINE, clip, at ?? undefined);
      // Another clip was selected meanwhile: nothing is changed behind the person's back.
      if (!shown.current) return;
      if (color !== null) return send({ color }, "Key out screen");
      onError(t.inspector.chromaKeyNoScreen);
      if (!inFormat) pick();
    } catch (error) {
      if (shown.current) onError((error as Error).message);
    } finally {
      if (shown.current) setReading(false);
    }
  };
  return (
    <div className="clip-inspector-group colour-grade chroma-key-control" role="group" aria-label={t.inspector.chromaKey} data-testid="chroma-key-control">
      <div className="colour-grade-sliders">
        <button
          className={`clip-inspector-button clip-inspector-switch${chromaKey ? " on" : ""}`}
          aria-pressed={chromaKey !== null}
          disabled={reading}
          data-tip={chromaKey ? t.inspector.chromaKeyOffTitle : t.inspector.chromaKeyOnTitle}
          onClick={() => {
            if (!chromaKey) return void turnOn();
            screenPicking.stop();
            send(null, "Remove green screen");
          }}
        >
          {reading ? t.inspector.chromaKeyReading : t.inspector.chromaKey}
        </button>
        {chromaKey && <ColourField stored={chromaKey.color} onCommit={(color) => send({ color }, "Change screen colour")} />}
        {(chromaKey || picking) && (
          <button
            className={`clip-inspector-button${picking ? " on" : ""}`}
            aria-pressed={picking}
            disabled={inFormat || at === null}
            data-tip={inFormat ? t.inspector.chromaKeyPickFormatTitle : t.inspector.chromaKeyPickTitle}
            onClick={() => (picking ? screenPicking.stop() : pick())}
          >
            {t.inspector.chromaKeyPick}
          </button>
        )}
        {chromaKey &&
          SLIDERS.map((name) => {
            const { label, title } = SLIDER_TEXT[name]();
            const { min, max } = CHROMA_KEY_LIMITS[name];
            return (
              <ReleaseSlider
                key={name}
                label={label}
                title={title}
                min={min}
                max={max}
                step={0.01}
                stored={chromaKey[name]}
                data={{ chroma: name }}
                onCommit={(value) => send({ [name]: value }, "Change green screen")}
              />
            );
          })}
      </div>
    </div>
  );
}

/** The screen's colour as the system's colour box shows it; saved once, when the box closes on another colour. */
function ColourField({ stored, onCommit }: { stored: string; onCommit: (color: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef({ stored, onCommit });
  latest.current = { stored, onCommit };
  useEffect(() => setDraft(null), [stored]);
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    // React's onChange is the browser's `input`, which fires for every colour passed on the way.
    const closed = () => {
      if (element.value !== latest.current.stored) latest.current.onCommit(element.value);
    };
    element.addEventListener("change", closed);
    return () => element.removeEventListener("change", closed);
  }, []);
  return (
    <label className="clip-field chroma-key-colour" data-tip={t.inspector.chromaKeyColorTitle}>
      <span className="clip-field-label is-static">{t.inspector.chromaKeyColor}</span>
      <input ref={input} type="color" aria-label={t.inspector.chromaKeyColor} value={draft ?? stored} onChange={(event) => setDraft(event.target.value)} />
    </label>
  );
}
