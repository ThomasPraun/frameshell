import { SUBTITLE_POSITIONS, type SubtitlePosition, type SubtitlePresetId, resolveSubtitleStyle } from "@frameshell/schema/subtitles";
import { useEffect, useMemo, useState } from "react";
import type { TimelineEdit } from "../../../shared/api.js";
import { SELECTION_TIMELINE } from "../selection.js";
import { t } from "../i18n.js";
import { useSubtitles } from "../subtitles/useSubtitles.js";
import { layoutTimeline } from "../timeline/layout.js";
import { useTimelineView } from "../timeline/useTimelineView.js";
import { sendClipEdit } from "./clip-edits.js";
import { Choice } from "./inspector-fields.js";

/** Preset names as the user reads them. */
const PRESET_LABELS: Record<SubtitlePresetId, { label: string; title: string }> = {
  "big-keyword": { label: t.inspector.presetBigKeyword, title: t.inspector.presetBigKeywordTitle },
  plain: { label: t.inspector.presetPlain, title: t.inspector.presetPlainTitle },
};

const POSITION_LABELS: Record<SubtitlePosition, string> = { top: t.inspector.positionTop, center: t.inspector.positionCenter, bottom: t.inspector.positionBottom };

/**
 * Settings of the selected subtitle track (SPEC §5.3): the track whose words
 * it shows, its style preset, position and speaker names. Each change is one `track.set` by
 * `ui`, saved at once and undoable from the timeline; the preview and export
 * both follow it. With `format` (the preview shows a format other than the
 * primary, ADR 0027) the style shown and set is that format's.
 */
export function SubtitleInspector({ track, format = null }: { track: string; format?: string | null }) {
  const { view } = useTimelineView(SELECTION_TIMELINE);
  const layout = useMemo(() => (view ? layoutTimeline(view) : null), [view]);
  const { tracks } = useSubtitles();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [track]);

  const row = layout?.rows.find((candidate) => candidate.id === track);
  const stored = view?.tracks.find((candidate) => candidate.id === track);
  if (!row || !stored || stored.kind !== "subtitles" || !layout) return null;
  const override = format !== null ? stored.formats?.[format]?.style : undefined;
  const { style } = resolveSubtitleStyle(override ? { ...stored.style, ...override } : stored.style);
  const resolved = tracks.find((candidate) => candidate.track === track);
  const missing = resolved?.missing ?? [];
  // Names come from the transcript's speakers: with none named, the switch would change nothing visible (#746).
  const named = resolved?.cues.some((cue) => cue.words.some((word) => word.speakerName !== undefined)) ?? false;
  const send = (args: Extract<TimelineEdit, { op: "track.set" }>["args"]) => {
    setError(null);
    sendClipEdit({ op: "track.set", args }).catch((failure: unknown) => setError((failure as Error).message));
  };
  /** A style change, in the format shown. */
  const restyle = (change: NonNullable<Extract<TimelineEdit, { op: "track.set" }>["args"]["style"]>) => send({ track, style: change, ...(format !== null ? { format } : {}) });
  // A program track too: its words are those of the angles and mics it plays (ADR 0052).
  const sources = layout.rows.filter((candidate) => candidate.kind === "video" || candidate.kind === "audio" || candidate.kind === "program");

  return (
    <div className="clip-inspector subtitle-inspector" role="group" aria-label={t.inspector.settingsOfSubtitleTrack(row.label)} data-track={track}>
      <span className="clip-inspector-name" title={track}>
        <span className="clip-inspector-track track-subtitles">{row.label}</span>
        {row.name ?? t.inspector.subtitles}
      </span>
      <label className="clip-field" data-tip={t.inspector.wordsOfTitle}>
        <span className="clip-field-label is-static">{t.inspector.wordsOf}</span>
        <select className="clip-field-select" aria-label={t.inspector.wordsOf} value={stored.follows ?? ""} onChange={(event) => send({ track, follows: event.target.value })}>
          {sources.map((source) => (
            <option key={source.id} value={source.id}>
              {source.name ? `${source.label} ${source.name}` : source.label}
            </option>
          ))}
        </select>
      </label>
      <Choice
        label={t.inspector.style}
        options={Object.entries(PRESET_LABELS).map(([id, { label, title }]) => ({ id, label, title }))}
        value={style.preset}
        onPick={(preset) => restyle({ preset: preset as SubtitlePresetId })}
      />
      <Choice
        label={t.inspector.position}
        options={SUBTITLE_POSITIONS.map((id) => ({ id, label: POSITION_LABELS[id], title: t.inspector.positionTitle(POSITION_LABELS[id].toLowerCase()) }))}
        value={style.position}
        onPick={(position) => restyle({ position: position as SubtitlePosition })}
      />
      <label className="clip-field" data-tip={named ? t.inspector.speakerNamesTitle : t.inspector.speakerNamesNoneTitle}>
        <input
          type="checkbox"
          aria-label={t.inspector.speakerNames}
          checked={style.speakerNames}
          // Turning it off stays possible; turning it on waits for a named speaker.
          disabled={!named && !style.speakerNames}
          onChange={(event) => restyle({ speakerNames: event.target.checked })}
        />
        <span className="clip-field-label is-static">{t.inspector.speakerNames}</span>
      </label>
      {!named && missing.length === 0 && (resolved?.cues.length ?? 0) > 0 && <span className="clip-inspector-hint">{t.inspector.speakerNamesNone}</span>}
      {format !== null && (
        <>
          <span className="clip-inspector-format" data-testid="inspector-format" data-tip={t.inspector.inFormatTitle(format)}>
            {t.inspector.inFormat(format)}
          </span>
          <button
            className="clip-inspector-button"
            disabled={override === undefined}
            data-tip={t.inspector.usePrimaryTitle(format)}
            onClick={() => send({ track, format, reset: true })}
          >
            {t.inspector.usePrimary}
          </button>
        </>
      )}
      {missing.length > 0 && (
        <span className="clip-inspector-hint" title={missing.join("\n")}>
          {t.inspector.noTranscript(missing.length === 1 ? missing[0]! : t.inspector.clipsAssets(missing.length))}
        </span>
      )}
      {error && (
        <span className="clip-inspector-error" role="status" title={error}>
          {error}
        </span>
      )}
    </div>
  );
}
