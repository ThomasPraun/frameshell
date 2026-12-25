import type { AssetInfo } from "@frameshell/protocol";
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { t } from "../i18n.js";
import { mediaSrc } from "../preview/media-src.js";
import { nextShuttle, transport } from "../preview/transport.js";
import { useAssets } from "../preview/useProgram.js";
import { SELECTION_TIMELINE } from "../selection.js";
import { type SourceMarks, keepMarks, marksOf, rangeOf, setMark, useSourceMarks } from "../source/marks.js";
import { formatTimecode } from "../timeline/layout.js";
import { addToTimeline, startMediaDrag } from "../timeline/media-drag.js";
import { useTimelineView } from "../timeline/useTimelineView.js";
import { isTag, windowOf } from "../windows.js";
import { isImagePath } from "../../../shared/image-files.js";

/** Steps of a backward shuttle, which a `<video>` cannot play by itself. */
const REVERSE_MS = 1000 / 24;

/**
 * A project video, sound or picture in its editor tab: watch it, mark where to start and end (I, O) and put that
 * stretch on the timeline with a button or a drag. J, K and L play as they do in the preview.
 */
export function SourceViewer({ path, mediaUrl, timeline }: { path: string; mediaUrl: string; timeline: boolean }) {
  const { view } = useTimelineView(SELECTION_TIMELINE);
  const assets = useAssets(view?.revision ?? null);
  const asset = assets?.get(path);
  const still = isImagePath(path);
  return (
    <div className="source-viewer" data-testid="source-viewer" data-path={path}>
      {still ? (
        <>
          <div className="source-picture" draggable={timeline} onDragStart={(event) => startMediaDrag(event.dataTransfer, [path])}>
            <img src={mediaSrc(mediaUrl, path)} alt={path} draggable={false} />
          </div>
          {timeline && (
            <div className="source-actions">
              <PlaceButtons path={path} />
            </div>
          )}
        </>
      ) : (
        <SourcePlayer key={path} path={path} asset={asset} mediaUrl={mediaUrl} fps={view?.fps ?? 30} timeline={timeline} />
      )}
    </div>
  );
}

function PlaceButtons({ path, range }: { path: string; range?: { in: number; out: number } | null }) {
  const ranges = range ? { [path]: range } : undefined;
  return (
    <>
      <button className="button" data-testid="source-insert" data-tip={t.media.insertHint} onClick={() => void addToTimeline([path], { start: transport.get().time, insert: true }, ranges)}>
        {t.media.insert}
      </button>
      <button className="button" data-testid="editor-add-to-timeline" data-tip={t.media.appendHint} onClick={() => void addToTimeline([path], undefined, ranges)}>
        {t.editor.addToTimeline}
      </button>
    </>
  );
}

function SourcePlayer({ path, asset, mediaUrl, fps, timeline }: { path: string; asset: AssetInfo | undefined; mediaUrl: string; fps: number; timeline: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const media = useRef<HTMLVideoElement>(null);
  const reverse = useRef<{ stop: () => void } | null>(null);
  const [time, setTime] = useState(0);
  /** Signed multiple of normal speed it plays at; 0 stopped. */
  const [rate, setRate] = useState(0);
  const [length, setLength] = useState(0);
  const [broken, setBroken] = useState(false);
  useSourceMarks();
  const marks = marksOf(path);

  const picture = asset?.media?.video ? true : asset?.media ? false : null;
  // Pictures from the proxy (any codec, project fps); a sound file as it is.
  const file = picture ? asset!.proxy : picture === false ? path : null;
  const duration = asset?.media?.duration ?? length;
  const range = rangeOf(marks, duration);
  const onFrame = (seconds: number) => Math.min(duration, Math.max(0, Math.round(seconds * fps) / fps));

  const stop = () => {
    reverse.current?.stop();
    reverse.current = null;
    media.current?.pause();
    setRate(0);
  };
  const seek = (seconds: number) => {
    const at = onFrame(seconds);
    if (media.current) media.current.currentTime = at;
    setTime(at);
  };
  const play = (next: number) => {
    const element = media.current;
    if (!element || !file) return;
    stop();
    transport.pause();
    setRate(next);
    if (next > 0) {
      if (element.currentTime >= duration - 1 / fps) element.currentTime = marks.in ?? 0;
      element.playbackRate = next;
      void element.play().catch(() => setRate(0));
      return;
    }
    const view = windowOf(element);
    let last = view.performance.now();
    const timer = view.setInterval(() => {
      const now = view.performance.now();
      const at = element.currentTime + (next * (now - last)) / 1000;
      last = now;
      seek(at);
      if (at <= 0) stop();
    }, REVERSE_MS);
    reverse.current = { stop: () => view.clearInterval(timer) };
  };
  const mark = (edge: "in" | "out") => keepMarks(path, setMark(marks, edge, onFrame(media.current?.currentTime ?? time)));

  useEffect(() => {
    root.current?.focus();
    return () => reverse.current?.stop();
  }, []);
  // One thing plays at a time.
  useEffect(() => transport.subscribe(() => transport.get().playing && !media.current?.paused && media.current?.pause()), []);
  // The clock of a playing element, every display frame: `timeupdate` comes four times a second.
  useEffect(() => {
    const element = media.current;
    if (rate <= 0 || !element) return;
    const view = windowOf(element);
    let request = view.requestAnimationFrame(function tick() {
      setTime(element.currentTime);
      request = view.requestAnimationFrame(tick);
    });
    return () => view.cancelAnimationFrame(request);
  }, [rate]);

  const toggle = () => (rate !== 0 ? stop() : play(1));
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === " " && isTag(event.target, "BUTTON")) return;
    if (key === " ") toggle();
    else if (key === "k") stop();
    else if (key === "l") play(nextShuttle(rate, 1));
    else if (key === "j") play(nextShuttle(rate, -1));
    else if (key === "i" && event.shiftKey) seek(marks.in ?? 0);
    else if (key === "o" && event.shiftKey) seek(marks.out ?? duration);
    else if (key === "i" || key === "o") mark(key === "i" ? "in" : "out");
    else if (key === "arrowleft" || key === "arrowright") {
      const step = event.shiftKey ? 1 : 1 / fps;
      stop();
      seek((media.current?.currentTime ?? time) + (key === "arrowleft" ? -step : step));
    } else if (key === "home") seek(0);
    else if (key === "end") seek(duration);
    else return;
    event.preventDefault();
  };

  const scrub = (event: PointerEvent<HTMLDivElement>) => {
    if (event.type === "pointerdown") {
      event.currentTarget.setPointerCapture(event.pointerId);
      stop();
    } else if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const box = event.currentTarget.getBoundingClientRect();
    seek(((event.clientX - box.left) / box.width) * duration);
  };
  const percent = (seconds: number) => `${duration > 0 ? (seconds / duration) * 100 : 0}%`;
  const failed = broken || asset?.state === "failed" || (picture === true && asset?.state === "ready" && !file);

  return (
    <div className="source-player" ref={root} tabIndex={-1} onKeyDown={onKeyDown}>
      <div
        className="source-picture"
        data-testid="source-picture"
        draggable={timeline && !!file}
        onDragStart={(event) => startMediaDrag(event.dataTransfer, [path], range ? { [path]: range } : undefined)}
        onClick={() => {
          root.current?.focus();
          toggle();
        }}
      >
        {file && (
          <video
            ref={media}
            src={mediaSrc(mediaUrl, file)}
            preload="auto"
            className={picture ? undefined : "is-sound"}
            aria-label={path}
            onLoadedMetadata={(event) => setLength(event.currentTarget.duration)}
            // Also comes, late, from the stop before a change of speed: only a player that is still paused counts.
            onPause={(event) => event.currentTarget.paused && !reverse.current && setRate(0)}
            onError={() => setBroken(true)}
          />
        )}
        {file && !picture && <p className="source-note">{path.split("/").pop()}</p>}
        {!file && <p className="source-note">{failed ? t.media.cannotPlay : t.media.preparing}</p>}
        {file && failed && <p className="source-note">{t.media.cannotPlay}</p>}
      </div>
      <div className="source-scrub" data-testid="source-scrub" role="slider" aria-label={t.media.position} aria-valuemin={0} aria-valuemax={duration} aria-valuenow={time} onPointerDown={scrub} onPointerMove={scrub}>
        {range && <span className="source-range" style={{ left: percent(range.in), width: percent(range.out - range.in) }} />}
        <span className="source-head" style={{ left: percent(time) }} />
      </div>
      <div className="source-actions">
        <button className="icon-button" aria-label={rate !== 0 ? t.preview.pause : t.preview.play} data-tip={t.media.playHint} disabled={!file} onClick={toggle}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d={rate !== 0 ? "M4.5 3h2.5v10H4.5zM9 3h2.5v10H9z" : "M4.5 2.5v11L13 8z"} fill="currentColor" />
          </svg>
        </button>
        <span className="timecode" data-testid="source-time">
          {formatTimecode(time, fps)}
        </span>
        {rate !== 0 && rate !== 1 && <span className="panel-meta">{`${rate}×`}</span>}
        <button className="button" data-testid="source-mark-in" data-tip={t.media.markInHint} data-tip-key="I" disabled={!file} aria-pressed={marks.in !== null} onClick={() => mark("in")}>
          {t.media.markIn}
        </button>
        <button className="button" data-testid="source-mark-out" data-tip={t.media.markOutHint} data-tip-key="O" disabled={!file} aria-pressed={marks.out !== null} onClick={() => mark("out")}>
          {t.media.markOut}
        </button>
        {range && (
          <>
            <span className="panel-meta" data-testid="source-range">
              {t.media.marked(formatTimecode(range.out - range.in, fps))}
            </span>
            <button className="link" onClick={() => keepMarks(path, { in: null, out: null } satisfies SourceMarks)}>
              {t.media.clearMarks}
            </button>
          </>
        )}
        {timeline && (
          <span className="source-place">
            <PlaceButtons path={path} range={range} />
          </span>
        )}
      </div>
    </div>
  );
}
