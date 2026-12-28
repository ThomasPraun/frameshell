import type { ElementAdjust } from "@frameshell/schema";
import { PLATFORM_IDS, type PlatformId, SAFE_ZONES } from "@frameshell/schema/safe-zones";
import { IDENTITY_PLACEMENT, type Placement, type Size } from "@frameshell/schema/composite";
import { type ResolvedFormat, scaledCaptions } from "@frameshell/schema/formats";
import { type CSSProperties, type MouseEvent, type PointerEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ProjectView } from "../../../shared/api.js";
import { openAskMenu } from "../ask/ask-agent.js";
import { FRAME_IMAGE_SHORTCUT, imageFromFrame } from "../frame-image.js";
import { cutOut, pickedCutout } from "../preview/cut-out.js";
import { holdSettled } from "../preview/element-edit.js";
import { elementMode, useElementMode } from "../preview/element-mode.js";
import { liveTarget } from "../preview/live.js";
import { SAFE_ZONE_KEY, type SafeZoneChoice, addableFormats, formatName, framePlatform, readSafeZoneChoice, safeRect } from "../preview/safe-zone.js";
import { PreviewPlayer } from "../preview/player.js";
import { type PlaceholderReason, type PlaceholderSpan, type Program, letterboxOverlay, placeholdersAt, programAt, withoutChromaKey } from "../preview/program.js";
import { screenPicking, useScreenPick } from "../preview/screen-pick.js";
import { dragPlacement, dragRotation, frameBox as placedBox, layerAt, layerBox, layersAt, placementEdit, turnOrigin } from "../preview/transform-edit.js";
import { transport, useTransport } from "../preview/transport.js";
import { useProgram, useProjectFormats, useProjectKind, useResolution } from "../preview/useProgram.js";
import { SELECTION_TIMELINE, selection, useSelection } from "../selection.js";
import { drawSubtitleLines, subtitleLines } from "../subtitles/model.js";
import { useCaptionStyle } from "../subtitles/caption-style.js";
import { useSubtitleFont, useSubtitles } from "../subtitles/useSubtitles.js";
import { formatTimecode } from "../timeline/layout.js";
import { useTimelineView } from "../timeline/useTimelineView.js";
import { PickLayer } from "./PickLayer.js";
import { forgetLivePages } from "../preview/live-pages.js";
import { ClipInspector } from "./ClipInspector.js";
import { DetachButton } from "./DetachControls.js";
import { ElementLayer } from "./ElementLayer.js";
import { LetterboxControl } from "./LetterboxControl.js";
import { LivePreview, type LiveShown } from "./LivePreview.js";
import { PanelHeader } from "./PanelHeader.js";
import { RenderSlates } from "./RenderSlates.js";
import { GroupInspector } from "./ShotInspector.js";
import { SubtitleInspector } from "./SubtitleInspector.js";
import { ScreenPickLayer } from "./ScreenPickLayer.js";
import { sendClipEdit } from "./clip-edits.js";
import { elementOf, isTag, listenEverywhere, windowOf } from "../windows.js";
import { rich, t } from "../i18n.js";
import { systemErrorText } from "../system-error.js";
import { useShootRecording } from "../shoot/recorder.js";
import { EXPORT_VIDEO_SHORTCUT, useVideoExport, videoExport } from "../export/store.js";

/** Canvas short side, px: the proxies' size (SPEC §6.3), so frames draw 1:1. */
const CANVAS_SHORT_SIDE = 540;
/** A clip without element adjustments. */
const NO_ELEMENTS: Readonly<Record<string, ElementAdjust>> = {};
/** Longest an element drag's page waits for the new render or live page before it goes anyway (ADR 0021), ms. */
const HOLD_MAX_MS = 60_000;
/** `FRAMESHELL_PREVIEW_PROBE=1` (main adds `?probe=1`): expose measurement hooks (ADR 0001 harness). */
const PROBE = new URLSearchParams(location.search).get("probe") === "1";

const PLACEHOLDER_TEXT: Record<PlaceholderReason, string> = {
  timeline: t.preview.nestedTimeline,
  ingest: t.preview.ingest,
  unavailable: t.preview.noPreview,
  multicam: t.preview.multicam,
  matte: t.preview.matte,
  matteAlpha: t.preview.matteAlpha,
};

/**
 * Program monitor (SPEC §3.4, ADR 0001): plays the main timeline's media
 * clips from their proxies at the playhead the timeline panel shares, every
 * video track composited as a layer. Space plays and pauses, arrows step a
 * frame (Shift: a second), Home/End jump to the ends. Clips it cannot play
 * yet show a placeholder. A click on a layer selects its clip; the selected
 * clip gets handles to move and scale it, and the inspector below sets its
 * placement and sound (a selected subtitle track's style is set there too;
 * subtitle tracks draw over the picture as export burns them). The region tool draws a rectangle on the frame for
 * "Chat about this" (SPEC §10): it becomes the shared selection, with the
 * playhead's time; Escape clears it. Right-click opens "Chat about this".
 * A generated clip whose render is not ready plays its composition live
 * when it is the topmost picture and its adapter supports it (ADR 0010).
 * Double-clicking a generated clip enters its elements (ADR 0021,
 * {@link ElementLayer}); Escape leaves, as do playing and selecting another clip.
 * With more than one format in `frameshell.json` (ADR 0027), the format
 * switcher shows the frame as that format exports it: untransformed footage
 * cut to cover it, overlays with alpha fitted, multicam shots reframed,
 * vertical captions larger, each clip with its override there; generated
 * clips play their renders at that format's size, which switching asks the
 * daemon for (they render then, a slate meanwhile). There the
 * handles and the inspector edit that format's override; element mode,
 * picking and live pages stay in the primary format.
 * The header's button moves the panel to its own window and back
 * (ADR 0012); F, pressed in the window it shows in, toggles full screen.
 * The playback keys work from every window of the project.
 */
export function PreviewPanel({
  project,
  detached,
  onDetach,
}: {
  project: ProjectView;
  /** Shown in its own window. */
  detached: boolean;
  /** Move the panel to its own window, or back when `detached`. */
  onDetach: () => void;
}) {
  const resolution = useResolution();
  // An image project (ADR 0017) is its first frame: no playhead, no playback, an image export.
  const still = useProjectKind() === "image";
  const formats = useProjectFormats();
  const [formatId, setFormatId] = useState<string | null>(null);
  /** The format shown: the one picked while the project still has it, else the primary. */
  const shown = formats.find((format) => format.id === formatId) ?? formats[0]!;
  const variant = !shown.primary;
  const program = useProgram(variant ? shown : undefined);
  const stillRef = useRef(still);
  stillRef.current = still;
  const { time, playing, shuttle, frames, fps } = useTransport();
  const frameBox = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const player = useRef<PreviewPlayer | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pickTool, setPickTool] = useState(false);
  const pickToolOn = useRef(false);
  pickToolOn.current = pickTool;
  /** Pick tool on or off; turning it on pauses, since it points at one frame. */
  const togglePick = useCallback(() => {
    if (!pickToolOn.current) transport.pause();
    setPickTool((on) => !on);
  }, []);
  const { view } = useTimelineView(SELECTION_TIMELINE);
  const [liveClip, setLiveClip] = useState<LiveShown | null>(null);
  const mode = useElementMode();
  const screenPick = useScreenPick();
  const shownFrame = variant ? shown : resolution;
  // Safe zones (#750): off until the viewer turns them on; the platform follows the frame unless they picked one.
  const [safeZone, setSafeZoneState] = useState<SafeZoneChoice>(() => {
    try {
      return readSafeZoneChoice(localStorage.getItem(SAFE_ZONE_KEY));
    } catch {
      return readSafeZoneChoice(null);
    }
  });
  const setSafeZone = (next: SafeZoneChoice) => {
    setSafeZoneState(next);
    try {
      localStorage.setItem(SAFE_ZONE_KEY, JSON.stringify(next));
    } catch {
      // Storage refused (private window): the choice lasts this session.
    }
  };
  const safePlatform = safeZone.platform ?? framePlatform(shownFrame);

  // Layout effects, this one and the program's: the engine gets a new program in the commit that shows its
  // placeholders, and `data-shown` (program frame on the canvas, absent while a previous program's picture shows) with it.
  useLayoutEffect(() => {
    const box = frameBox.current!;
    const instance = new PreviewPlayer(
      box,
      project.mediaUrl,
      {
        onTime: (at) => transport.report(at),
        onShown: (frame) => {
          if (frame === null) box.removeAttribute("data-shown");
          else box.setAttribute("data-shown", String(frame));
        },
        onError: (message) => setNotice(message),
        onSilent: () => setNotice(t.preview.noAudio),
        onGradeOff: () => setNotice(t.preview.gradeOff),
      },
      { probe: PROBE },
    );
    player.current = instance;
    // Live pages belong to one project: another one asks again.
    forgetLivePages();
    const detach = transport.attach(instance);
    instance.seek(transport.get().time);
    return () => {
      detach();
      instance.dispose();
      player.current = null;
    };
  }, [project.mediaUrl]);

  const shooting = useShootRecording();
  useEffect(() => player.current?.setMuted(shooting), [shooting, project.mediaUrl]);

  useLayoutEffect(() => {
    if (!program) return;
    // The person points at the screen itself, so the clip being picked on shows as filmed.
    player.current?.setProgram(screenPick ? withoutChromaKey(program, screenPick) : program);
    transport.setProgram(program.frames, program.fps);
  }, [program, screenPick]);

  useEffect(() => {
    if (!still) return;
    transport.pause();
    transport.seek(0);
  }, [still, program]);

  /** Alpha of the pictures on the canvas at a point; empty (all opaque) without a player. */
  const alphaAt = useCallback(
    (point: { x: number; y: number }) => player.current?.alphaAt(point) ?? Promise.resolve({ frame: -1, layers: new Map<number, number>() }),
    [],
  );

  const aspect = shownFrame.width / shownFrame.height;
  const canvasSize = useMemo(() => {
    const scale = CANVAS_SHORT_SIDE / Math.min(shownFrame.width, shownFrame.height);
    const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
    return { width: even(shownFrame.width), height: even(shownFrame.height) };
  }, [shownFrame.width, shownFrame.height]);
  useEffect(() => {
    player.current?.setSize(canvasSize.width, canvasSize.height);
  }, [canvasSize]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || editable(event.target)) return;
      const second = transport.get().fps;
      const panel = body.current;
      const doc = panel?.ownerDocument;
      // Full screen needs a key press in the window the preview is in: a browser grants it to that window alone.
      const here = panel !== null && windowOf(event.target) === windowOf(panel);
      // Playback keys mean nothing in an image project; the picture is frame 0.
      const timed = !stillRef.current;
      if (event.key === "Escape" && here && doc?.fullscreenElement) leaveFullScreen(doc);
      else if (event.key === "Escape" && screenPicking.get()) screenPicking.stop();
      else if (event.key === "Escape" && elementMode.get().clip) elementMode.leave();
      else if ((event.key === "f" || event.key === "F") && !event.shiftKey && here) toggleFullScreen(panel);
      else if (!timed && [" ", "ArrowLeft", "ArrowRight", "Home", "End", "j", "k", "l"].includes(event.key)) return;
      else if (event.key === " " && !isTag(event.target, "BUTTON")) transport.toggle();
      else if (event.code === "KeyJ" && !event.shiftKey) transport.shuttle(-1);
      else if (event.code === "KeyK" && !event.shiftKey) transport.pause();
      else if (event.code === "KeyL" && !event.shiftKey) transport.shuttle(1);
      else if (event.key === "ArrowLeft") transport.step(event.shiftKey ? -second : -1);
      else if (event.key === "ArrowRight") transport.step(event.shiftKey ? second : 1);
      else if (event.key === "Home") transport.seek(0);
      else if (event.key === "End") transport.seek(Infinity);
      else if (event.key === "Escape" && (selection.get().region || selection.get().points.length > 0)) selection.clear();
      else if (event.key === "Escape" && pickToolOn.current) setPickTool(false);
      else if ((event.key === "i" || event.key === "I") && !event.shiftKey) togglePick();
      else return;
      event.preventDefault();
    };
    return listenEverywhere("keydown", onKey);
  }, [togglePick]);

  const frame = Math.min(Math.floor(time * fps + 1e-6), Math.max(0, frames - 1));
  const empty = program !== null && program.frames === 0;
  const live = useMemo(() => (program && !variant ? liveTarget(program, frame) : null), [program, frame, variant]);

  // Element mode belongs to one paused frame of the project frame, and to the selected clip.
  const { clips: selectedClips } = useSelection();
  const editing = mode.clip !== null && selectedClips.length === 1 && selectedClips[0] === mode.clip;
  useEffect(() => {
    if (mode.clip && (playing || variant || pickTool || !editing)) elementMode.leave();
  }, [mode.clip, playing, variant, pickTool, editing]);
  useEffect(() => () => elementMode.leave(), [project.mediaUrl]);
  // Picking a screen's colour belongs to the selected clip, on a paused frame of the project frame.
  const pickable = screenPick !== null && selectedClips.length === 1 && selectedClips[0] === screenPick;
  useEffect(() => {
    if (screenPick && (playing || variant || pickTool || !pickable)) screenPicking.stop();
  }, [screenPick, playing, variant, pickTool, pickable]);
  useEffect(() => () => screenPicking.stop(), [project.mediaUrl]);
  // An element drag's page shows instead of the clip's render until the new render or live page is there.
  useEffect(() => {
    player.current?.hideClip(mode.held?.clip ?? null);
  }, [mode.held]);
  useEffect(() => {
    if (mode.held && program && holdSettled(program, frame, mode.held, liveClip)) elementMode.release();
  }, [mode.held, program, frame, liveClip]);
  useEffect(() => {
    if (!mode.held) return;
    const view = windowOf(body.current);
    const timer = view.setTimeout(() => elementMode.release(), HOLD_MAX_MS);
    return () => view.clearTimeout(timer);
  }, [mode.held]);
  const elements = useMemo(() => {
    const stored = view?.tracks.flatMap((track) => track.clips).find((clip) => clip.id === mode.clip)?.["elements"];
    return typeof stored === "object" && stored !== null ? (stored as Record<string, ElementAdjust>) : NO_ELEMENTS;
  }, [view, mode.clip]);
  return (
    <div className="preview-body" ref={body} data-testid="preview-body">
      <PanelHeader
        actions={
          <>
            {still ? <ExportImageButton disabled={empty} onNotice={setNotice} /> : <ExportVideoButton disabled={empty} />}
            <DetachButton name={t.workspace.preview.toLowerCase()} detached={detached} onClick={onDetach} testId="preview-detach" />
          </>
        }
      >
        <span className="panel-title">{t.workspace.preview}</span>
        {still ? (
          <span className="panel-meta preview-size" data-testid="preview-size">{`${resolution.width}×${resolution.height}`}</span>
        ) : (
          <>
            <span className="timecode" aria-label={t.preview.playhead} data-testid="playhead">
              {formatTimecode(time, fps)}
            </span>
            <span className="panel-meta preview-duration" aria-label={t.preview.duration}>
              <DurationText timecode={formatTimecode(frames / fps, fps)} />
            </span>
          </>
        )}
      </PanelHeader>
      <div className="preview-main">
        <div className="preview-stage">
          <div
            ref={frameBox}
            className="preview-frame"
            style={{ "--frame-aspect": aspect } as CSSProperties}
            data-testid="preview-frame"
            data-playing={playing || undefined}
            data-format={shown.id}
            data-variant={variant || undefined}
            role="img"
            aria-label={empty ? t.preview.emptyMonitor : still ? t.preview.pictureMonitor : t.preview.monitorAt(formatTimecode(time, fps))}
            onContextMenu={(event) => {
              const picked = still ? pickedCutout(selection.get()) : null;
              openAskMenu(
                event,
                picked
                  ? [{ label: t.preview.cutOut, run: () => void cutOut(picked).catch((error: Error) => setNotice(error.message)) }]
                  : still || empty
                    ? []
                    : [{ label: t.preview.imageFromFrame, shortcut: FRAME_IMAGE_SHORTCUT, run: () => void imageFromFrame().catch((error: Error) => setNotice(error.message)) }],
              );
            }}
          >
            {empty && <p className="preview-caption">{still ? t.preview.emptyPicture : t.preview.emptyCaption}</p>}
            {program && <Placeholder program={program} frame={frame} output={shownFrame} />}
            {/* A generated clip still rendering plays its composition live, above the canvas (ADR 0010). */}
            <LivePreview
              target={live}
              timeline={view?.timeline ?? null}
              time={time}
              fps={fps}
              resolution={resolution}
              hidden={live !== null && mode.held?.clip === live.clip}
              onLive={setLiveClip}
            />
            {program && <RenderSlates program={program} frame={frame} live={mode.held?.clip ?? liveClip?.clip ?? null} />}
            {program && <LetterboxBars program={program} output={shownFrame} />}
            {/* Subtitles read over every picture, the render slates and the letterbox bars. Neither takes a click. */}
            <SubtitleOverlay size={canvasSize} frame={frame} format={shown} mediaUrl={project.mediaUrl} />
            {safeZone.on && !empty && <SafeZoneOverlay platform={safePlatform} frame={shownFrame} />}
            {program && !playing && !editing && <Handles program={program} frame={frame} frameRef={frameBox} alphaAt={alphaAt} format={variant ? shown : null} />}
            {program && editing && view && !playing && !variant && !pickTool && (
              <ElementLayer program={program} frame={frame} timeline={view.timeline} clip={mode.clip!} elements={elements} onNotice={setNotice} />
            )}
            {screenPick && view && !empty && <ScreenPickLayer clip={screenPick} timeline={view.timeline} time={time} onNotice={setNotice} />}
            <PickLayer active={pickTool && !empty && !variant} fps={fps} frame={frame} program={program} timeline={view?.timeline ?? null} alphaAt={alphaAt} photos={still} />
          </div>
        </div>
        <Inspector
          format={variant ? shown.id : null}
          fillOf={
            variant && program
              ? (clip) => {
                  const box = layerBox(program, frame, clip, shown);
                  return box?.covered ? box.placement : null;
                }
              : null
          }
        />
        <TransportBar
          still={still}
          playing={playing || shuttle !== 0}
          shuttle={shuttle}
          disabled={frames === 0}
          notice={notice}
          pickTool={pickTool && !variant}
          onPickTool={togglePick}
          formats={still ? [] : formats}
          format={shown.id}
          onFormat={(id) => {
            setPickTool(false);
            setFormatId(id);
          }}
          safeZone={still ? null : safeZone}
          safePlatform={safePlatform}
          onSafeZone={setSafeZone}
          onNotice={setNotice}
        />
      </div>
    </div>
  );
}

/** Longest a leave waits for the window to settle into full screen, should main never report it. */
const FULL_SCREEN_SETTLE_CAP_MS = 10_000;
/** Documents with a request to leave full screen already on its way. */
const leaving = new WeakSet<Document>();

/** Enter full screen with the preview alone, or leave it. */
function toggleFullScreen(panel: HTMLElement): void {
  const doc = panel.ownerDocument;
  if (doc.fullscreenElement) return leaveFullScreen(doc);
  // Refused (no key press in this window): nothing changes.
  void panel.requestFullscreen().catch(() => undefined);
}

/**
 * Leave full screen in `doc`, once its window settled into it. macOS animates into full screen and drops a request to
 * leave during the animation, which would block every later one; the document cannot tell, main reports it
 * (`enter-full-screen`).
 */
function leaveFullScreen(doc: Document): void {
  if (leaving.has(doc)) return;
  leaving.add(doc);
  const detached = doc.defaultView !== window;
  const settled = window.frameshell.panels.fullScreenSettled(detached ? "preview" : null).catch(() => undefined);
  const cap = new Promise((resolve) => setTimeout(resolve, FULL_SCREEN_SETTLE_CAP_MS));
  void Promise.race([settled, cap]).then(() => {
    leaving.delete(doc);
    if (doc.fullscreenElement) void doc.exitFullscreen().catch(() => undefined);
  });
}

/**
 * Settings of the selection: a subtitle track's style, a program track's
 * angles, else the selected clip's placement and sound (or a shot's layout).
 * `format`: the format the preview shows when not the primary (ADR 0027), whose overrides placement and style edit;
 * `fillOf`: there, the placement that fills the frame of a clip whose picture covers it at the playhead, else null.
 */
function Inspector({ format, fillOf }: { format: string | null; fillOf: ((clip: string) => Placement | null) | null }) {
  const { track, clips } = useSelection();
  const { view } = useTimelineView(SELECTION_TIMELINE);
  const kind = track === null ? undefined : view?.tracks.find((candidate) => candidate.id === track)?.kind;
  if (track !== null && kind === "subtitles") return <SubtitleInspector track={track} format={format} />;
  if (track !== null && kind === "program" && clips.length === 0) return <GroupInspector track={track} />;
  return <ClipInspector format={format} fillOf={fillOf} />;
}

/**
 * The timeline's letterbox (ADR 0043): black bars over every picture, the live page and the render slates, under the
 * captions, at the pixels export paints them. They take no click.
 */
function LetterboxBars({ program, output }: { program: Program; output: Size }) {
  const percent = (fraction: number) => `${fraction * 100}%`;
  return letterboxOverlay(program, output).map((bar, index) => (
    <div
      key={index}
      className="preview-letterbox"
      aria-hidden="true"
      data-testid="preview-letterbox"
      style={{ left: percent(bar.left), top: percent(bar.top), width: percent(bar.width), height: percent(bar.height) }}
    />
  ));
}

/**
 * Subtitle lines at program frame `frame`, drawn over the picture on a
 * canvas the size of the player's, in the project style's look and face (ADR 0028), as export burns them.
 * `data-frame` names the frame drawn once the face is loaded (tests wait on it).
 */
function SubtitleOverlay({ size, frame, format, mediaUrl }: { size: Size; frame: number; format: ResolvedFormat; mediaUrl: string }) {
  const captionStyle = useCaptionStyle(mediaUrl);
  const { tracks: stored } = useSubtitles(format.primary ? undefined : format.id, captionStyle.tokens);
  const tracks = useMemo(() => scaledCaptions(stored, format), [stored, format]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const ready = useSubtitleFont(canvas, captionStyle);
  useLayoutEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    if (element.width !== size.width || element.height !== size.height) {
      element.width = size.width;
      element.height = size.height;
    }
    context.clearRect(0, 0, size.width, size.height);
    if (!ready) return;
    const lines = subtitleLines(tracks, frame, size, (text, font) => {
      context.font = font;
      return context.measureText(text).width;
    });
    drawSubtitleLines(context, lines);
    element.dataset["frame"] = String(frame);
    element.dataset["text"] = lines.map((line) => line.text).join("\n");
    element.dataset["active"] = lines.map((line) => line.active ?? "").join("\n");
  }, [tracks, frame, size, ready]);
  return <canvas ref={canvas} className="preview-subtitles" aria-hidden="true" data-testid="preview-subtitles" />;
}

/**
 * The base layer's placeholder fills the frame; a shot's angle with no picture yet fills its tile; upper layers'
 * are listed small, over the picture.
 */
function Placeholder({ program, frame, output }: { program: Program; frame: number; output: Size }) {
  const { base, tiles, notes } = placeholdersAt(program, frame, output);
  const { width, height } = output;
  const slate = (span: PlaceholderSpan) => (
    <>
      <p>{PLACEHOLDER_TEXT[span.reason]}</p>
      <p className="preview-placeholder-detail">{rich(t.preview.clipOf, { type: <code>{span.type}</code>, clip: <code>{span.clip}</code> })}</p>
    </>
  );
  return (
    <>
      {base && (
        <div className="preview-placeholder" data-testid="preview-placeholder" data-reason={base.reason}>
          {slate(base)}
        </div>
      )}
      {tiles.map(({ span, layer, tile }) => (
        <div
          key={`${layer}:${span.clip}`}
          className="preview-placeholder preview-placeholder-tile"
          data-testid="preview-angle-placeholder"
          data-reason={span.reason}
          data-angle={span.angle?.id}
          style={{ left: percent(tile.left / width), top: percent(tile.top / height), width: percent(tile.width / width), height: percent(tile.height / height) }}
        >
          {slate(span)}
        </div>
      ))}
      {notes.length > 0 && (
        <ul className="preview-layer-notes" aria-label={t.preview.hiddenLayers}>
          {notes.map(({ span, layer }) => (
            <li key={`${layer}:${span.clip}`} data-testid="preview-layer-placeholder" data-reason={span.reason}>
              {t.preview.layerNote(layer + 1, PLACEHOLDER_TEXT[span.reason], span.type, span.clip)}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** A fraction of the frame as a CSS length. */
const percent = (value: number) => `${value * 100}%`;

/** Clip id the timeline holds for a picture: a nested timeline's clips (`n1/c2`) belong to their nested clip. */
const timelineClip = (id: string) => id.split("/")[0]!;

/**
 * Click-to-select over the frame, and move/scale handles on the one selected
 * clip while it shows. A drag moves a ghost of its box; release saves the
 * placement as one `clip.set` (the picture follows once the daemon has it).
 * Clips of nested timelines select their nested clip and get no handles:
 * their placement is composed, not stored. A double-click on a generated
 * clip of the timeline enters its elements (ADR 0021). In a `format` other
 * than the primary (ADR 0027) a drag sets the clip's override there, and
 * element mode stays in the primary.
 */
function Handles({
  program,
  frame,
  frameRef,
  alphaAt,
  format,
}: {
  program: Program;
  frame: number;
  frameRef: RefObject<HTMLDivElement | null>;
  alphaAt: (point: { x: number; y: number }) => Promise<{ frame: number; layers: Map<number, number> }>;
  /** The format shown when it is not the primary; null in the primary. */
  format: ResolvedFormat | null;
}) {
  const { clips } = useSelection();
  const selected = clips.length === 1 ? clips[0]! : null;
  const output = format ?? program.resolution;
  const target = selected ? layerBox(program, frame, selected, output) : null;
  const drag = useRef<{ pointer: number; kind: "move" | "scale" | "turn"; from: { x: number; y: number }; start: Placement } | null>(null);
  const turnable = target !== null && target.cut !== undefined ? target.cut.rotation : 0;
  const [turning, setTurning] = useState<{ clip: string; rotation: number } | null>(null);
  const [ghost, setGhost] = useState<{ clip: string; placement: Placement } | null>(null);

  // The saved placement arrived (or the selection moved on): the ghost has done its job.
  useEffect(() => {
    if (ghost && (!target || ghost.clip !== selected || samePlacement(ghost.placement, target.placement))) setGhost(null);
  }, [ghost, selected, target]);
  useEffect(() => {
    if (turning && (!target || turning.clip !== selected || (drag.current === null && turning.rotation === turnable))) setTurning(null);
  }, [turning, selected, target, turnable]);

  const local = (event: PointerEvent) => {
    const rect = frameRef.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top, width: rect.width, height: rect.height };
  };

  // The clip the user sees at that pixel (ADR 0011): transparent parts of an overlay let the click through.
  const onSelect = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button === 0) selectAt(event);
  };
  const selectAt = (event: PointerEvent) => {
    const at = local(event);
    const point = { x: at.x / at.width, y: at.y / at.height };
    void alphaAt(point).then((shown) => {
      // Alpha of another frame (still decoding) says nothing about this one: boxes alone decide.
      const alpha = shown.frame === frame ? (layer: number) => shown.layers.get(layer) : undefined;
      const hit = layerAt(program, frame, point, alpha, output);
      if (hit) selection.selectClips([timelineClip(hit)], "preview");
      else selection.clear();
    });
  };

  // The generated clip the user sees at that pixel, and nothing above it that paints there.
  const enterAt = (event: MouseEvent<HTMLDivElement>) => {
    if (format) return;
    const rect = frameRef.current!.getBoundingClientRect();
    const point = { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
    void alphaAt(point).then((shown) => {
      const alpha = shown.frame === frame ? (layer: number) => shown.layers.get(layer) : undefined;
      const hit = layersAt(program, frame, point, alpha).find((candidate) => candidate.paints);
      if (!hit || hit.kind !== "generated" || hit.clip.includes("/")) return;
      selection.selectClips([hit.clip], "preview");
      elementMode.enter(hit.clip);
    });
  };

  const onHandleDown = (kind: "move" | "scale" | "turn") => (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !target) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const at = local(event);
    drag.current = { pointer: event.pointerId, kind, from: { x: at.x, y: at.y }, start: target.placement };
  };
  const dragged = (event: PointerEvent) => {
    const active = drag.current;
    if (!active || active.kind === "turn" || active.pointer !== event.pointerId) return null;
    const at = local(event);
    return dragPlacement({ kind: active.kind, start: active.start, from: active.from, to: { x: at.x, y: at.y }, frame: at, project: program.resolution });
  };
  const onHandleMove = (event: PointerEvent) => {
    const placement = dragged(event);
    if (placement && selected) setGhost({ clip: selected, placement });
  };
  const onHandleUp = (event: PointerEvent) => {
    const placement = dragged(event);
    const start = drag.current?.start;
    drag.current = null;
    if (!placement || !start || !selected) return;
    // A covering picture has no placement of its own yet: the drag stores the whole placement it ends with.
    const before = target?.covered && !samePlacement(start, placement) ? IDENTITY_PLACEMENT : start;
    const edit = placementEdit(selected, before, placement, format?.id);
    if (!edit) {
      // A click, not a drag: the handles cover the whole box, so pick what shows at that pixel (maybe a layer above).
      setGhost(null);
      selectAt(event);
      return;
    }
    setGhost({ clip: selected, placement });
    sendClipEdit(edit).catch(() => setGhost(null));
  };

  const turned = (event: PointerEvent): number | null => {
    const active = drag.current;
    if (!active || active.kind !== "turn" || active.pointer !== event.pointerId) return null;
    const at = local(event);
    return dragRotation({ start: active.start, from: active.from, to: { x: at.x, y: at.y }, frame: at, project: program.resolution }, turnable, event.shiftKey);
  };
  const onTurnMove = (event: PointerEvent) => {
    event.stopPropagation();
    const rotation = turned(event);
    if (rotation !== null && selected) setTurning({ clip: selected, rotation });
  };
  const onTurnUp = (event: PointerEvent) => {
    event.stopPropagation();
    const rotation = turned(event);
    drag.current = null;
    if (rotation === null || !selected || rotation === turnable) return setTurning(null);
    setTurning({ clip: selected, rotation });
    sendClipEdit(
      { op: "clip.set", args: { clip: selected, transform: { ...(target?.covered ? target.placement : {}), rotation }, ...(format ? { format: format.id } : {}) } },
      { label: "Rotate clip" },
    ).catch(() => setTurning(null));
  };

  const editable = target !== null && selected !== null && !selected.includes("/");
  const shown = editable ? (ghost?.clip === selected ? placedBox(program.resolution, target.size, ghost.placement, output, target.cut) : target.box) : null;
  const rotation = turning?.clip === selected ? turning!.rotation : turnable;
  const origin = target?.cut ? turnOrigin(target.cut) : { x: 0.5, y: 0.5 };
  const footage = target !== null && takesTurn(program, frame, target.layer);
  return (
    <div className="preview-hit" onPointerDown={onSelect} onDoubleClick={enterAt} data-testid="preview-hit">
      {shown && (
        <div
          className="layer-handles"
          data-testid="layer-handles"
          data-clip={selected}
          style={{
            left: percent(shown.left),
            top: percent(shown.top),
            width: percent(shown.width),
            height: percent(shown.height),
            ...(rotation !== 0 ? { transform: `rotate(${rotation}deg)`, transformOrigin: `${percent(origin.x)} ${percent(origin.y)}` } : {}),
          }}
          onPointerDown={onHandleDown("move")}
          onPointerMove={onHandleMove}
          onPointerUp={onHandleUp}
          onLostPointerCapture={() => (drag.current = null)}
          title={t.preview.dragHandle}
        >
          {(["nw", "ne", "sw", "se"] as const).map((corner) => (
            <span
              key={corner}
              className={`layer-handle ${corner}`}
              data-testid={`layer-handle-${corner}`}
              onPointerDown={onHandleDown("scale")}
              onPointerMove={onHandleMove}
              onPointerUp={onHandleUp}
            />
          ))}
          {footage && (
            <span
              className="layer-turn"
              data-testid="layer-turn"
              title={t.preview.turnHandle}
              onPointerDown={onHandleDown("turn")}
              onPointerMove={onTurnMove}
              onPointerUp={onTurnUp}
            >
              {turning ? `${rotation}°` : null}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** True when the picture on `layer` is a file's, which takes a turn and a crop; a generated clip does not. */
function takesTurn(program: Program, frame: number, layer: number): boolean {
  const kind = programAt(program, frame, layer)?.kind;
  return kind === "media" || kind === "still";
}

function samePlacement(a: Placement, b: Placement): boolean {
  return a.x === b.x && a.y === b.y && a.scale === b.scale && a.opacity === b.opacity;
}

/** Value of an "Add format" entry of the switcher: never a format id, which has no colon. */
const ADD_FORMAT = "add:";

/**
 * The format switcher (ADR 0027): the project's formats, the main one first, then the built-ins it lacks under
 * "Add format" (#750). Adding one goes through the daemon (`format.add`, journaled) and shows it.
 */
function FormatSwitcher({
  formats,
  format,
  primary,
  onFormat,
  onNotice,
}: {
  formats: readonly ResolvedFormat[];
  format: string;
  primary: boolean;
  onFormat: (id: string) => void;
  onNotice: (notice: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const addable = addableFormats(formats);
  const add = async (id: string) => {
    setAdding(true);
    try {
      await window.frameshell.project.addFormat(id);
      onFormat(id);
      onNotice(t.preview.formatAdded(formatName(id)));
    } catch (error) {
      onNotice((error as Error).message);
    } finally {
      setAdding(false);
    }
  };
  return (
    <select
      className={`clip-field-select preview-format${primary ? "" : " on"}`}
      aria-label={t.preview.format}
      data-tip={t.preview.formatHint}
      data-testid="preview-format"
      value={format}
      disabled={adding}
      onChange={(event) => {
        const value = event.target.value;
        if (value.startsWith(ADD_FORMAT)) void add(value.slice(ADD_FORMAT.length));
        else onFormat(value);
      }}
    >
      {formats.map(({ id, width, height, primary: main }) => (
        <option key={id} value={id}>
          {main ? t.preview.formatMain(width, height) : t.preview.formatOption(formatName(id), width, height)}
        </option>
      ))}
      {addable.length > 0 && (
        <optgroup label={t.preview.addFormatGroup}>
          {addable.map(({ id, width, height }) => (
            <option key={id} value={`${ADD_FORMAT}${id}`}>
              {t.preview.addFormatOption(formatName(id), width, height)}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

/** The safe-zone switch, and once on, which platform's zone shows (#750). */
function SafeZoneControl({ choice, platform, onChange }: { choice: SafeZoneChoice; platform: PlatformId; onChange: (choice: SafeZoneChoice) => void }) {
  return (
    <>
      <button
        className={`icon-button safe-zone-toggle${choice.on ? " on" : ""}`}
        aria-label={t.preview.safeZones}
        aria-pressed={choice.on}
        data-tip={t.preview.safeZonesHint}
        data-testid="preview-safe-zones"
        onClick={() => onChange({ ...choice, on: !choice.on })}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <rect x="1.5" y="2.5" width="13" height="11" rx="1" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <rect x="4" y="5" width="8" height="6" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray="2 1.5" />
        </svg>
      </button>
      {choice.on && (
        <select
          className="clip-field-select preview-safe-platform"
          aria-label={t.preview.safeZonePlatform}
          data-testid="preview-safe-platform"
          value={platform}
          onChange={(event) => onChange({ on: true, platform: PLATFORM_IDS.find((id) => id === event.target.value) ?? null })}
        >
          {PLATFORM_IDS.map((id) => (
            <option key={id} value={id}>
              {t.preview.platforms[id] ?? id}
            </option>
          ))}
        </select>
      )}
    </>
  );
}

/**
 * Where `platform`'s app covers the picture, over the frame: the covered edges shaded, the safe rectangle outlined
 * and named. From `safe-zones.ts` scaled to the frame shown; takes no click.
 */
function SafeZoneOverlay({ platform, frame }: { platform: PlatformId; frame: Size }) {
  const rect = safeRect(platform, frame);
  const name = t.preview.platforms[platform] ?? platform;
  const label = t.preview.safeZoneLabel(name, SAFE_ZONES[platform].measured);
  return (
    <div className="safe-zone" data-testid="preview-safe-zone" data-platform={platform} aria-hidden="true">
      <div
        className="safe-zone-rect"
        style={{ top: `${rect.top * 100}%`, right: `${rect.right * 100}%`, bottom: `${rect.bottom * 100}%`, left: `${rect.left * 100}%` }}
      >
        <span className="safe-zone-label">{rect.sameShape ? label : `${label} · ${t.preview.safeZoneOtherShape(name)}`}</span>
      </div>
    </div>
  );
}

function TransportBar({
  still,
  playing,
  shuttle,
  disabled,
  notice,
  pickTool,
  onPickTool,
  formats,
  format,
  onFormat,
  safeZone,
  safePlatform,
  onSafeZone,
  onNotice,
}: {
  /** An image project: the tools stay, the playback buttons go. */
  still: boolean;
  playing: boolean;
  /** Speed of a fast or backward run; 0 without one. */
  shuttle: number;
  disabled: boolean;
  notice: string | null;
  pickTool: boolean;
  onPickTool: () => void;
  /** Project formats, primary first; the switcher shows in a video project, empty in an image one. */
  formats: readonly ResolvedFormat[];
  /** Id of the format shown. */
  format: string;
  onFormat: (id: string) => void;
  /** The safe-zone overlay's choice; null where there is none (an image project). */
  safeZone: SafeZoneChoice | null;
  /** The platform whose zone shows: the picked one, else the frame's. */
  safePlatform: PlatformId;
  onSafeZone: (choice: SafeZoneChoice) => void;
  /** Show a refusal or a result in the bar. */
  onNotice: (notice: string) => void;
}) {
  const primary = formats[0]?.id === format || formats.length === 0;
  return (
    <div className="preview-transport" role="toolbar" aria-label={t.preview.transport}>
      <div className="preview-transport-tools">
        <button
          className={`icon-button region-toggle${pickTool ? " on" : ""}`}
          aria-label={t.preview.pick}
          aria-pressed={pickTool}
          data-tip={t.preview.pickHint}
          disabled={disabled || !primary}
          onClick={onPickTool}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2 5V2h3M11 2h3v3M14 11v3h-3M5 14H2v-3" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M8 6v4M6 8h4" fill="none" stroke="currentColor" strokeWidth="1.2" />
          </svg>
        </button>
        {formats.length > 0 && <FormatSwitcher formats={formats} format={format} primary={primary} onFormat={onFormat} onNotice={onNotice} />}
        {safeZone && <SafeZoneControl choice={safeZone} platform={safePlatform} onChange={onSafeZone} />}
        {!still && <LetterboxControl format={primary ? null : format} onError={onNotice} />}
      </div>
      {!still && (
        <div className="preview-transport-buttons">
          <button className="icon-button" aria-label={t.preview.goToStart} data-tip={t.preview.goToStartHint} disabled={disabled} onClick={() => transport.seek(0)}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 3v10M12 3.5L6 8l6 4.5z" fill="currentColor" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
            </svg>
          </button>
          <button className="icon-button" aria-label={t.preview.prevFrame} data-tip={t.preview.prevFrameHint} disabled={disabled} onClick={() => transport.step(-1)}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M10 3.5L4.5 8l5.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
            </svg>
          </button>
          <button
            className={`icon-button preview-play${playing ? " playing" : ""}`}
            aria-label={playing ? t.preview.pause : t.preview.play}
            data-tip={playing ? t.preview.pauseHint : t.preview.playHint}
            disabled={disabled}
            onClick={() => transport.toggle()}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              {playing ? <path d="M4.5 3h2.5v10H4.5zM9 3h2.5v10H9z" fill="currentColor" /> : <path d="M4.5 2.5v11L13 8z" fill="currentColor" />}
            </svg>
          </button>
          {shuttle !== 0 && (
            <span className="panel-meta" data-testid="preview-shuttle">
              {`${shuttle}×`}
            </span>
          )}
          <button className="icon-button" aria-label={t.preview.nextFrame} data-tip={t.preview.nextFrameHint} disabled={disabled} onClick={() => transport.step(1)}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M6 3.5L11.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
            </svg>
          </button>
          <button className="icon-button" aria-label={t.preview.goToEnd} data-tip={t.preview.goToEndHint} disabled={disabled} onClick={() => transport.seek(Infinity)}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M12 3v10M4 3.5L10 8l-6 4.5z" fill="currentColor" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
      )}
      {notice && (
        <span className="preview-notice" role="status" title={notice}>
          {notice}
        </span>
      )}
    </div>
  );
}

/** The duration with its frames in their own span, which a narrow preview leaves out to show the rest whole (#745). */
function DurationText({ timecode }: { timecode: string }) {
  const cut = timecode.length - 3;
  return (
    <>
      {timecode.slice(0, cut)}
      <span className="preview-duration-frames">{timecode.slice(cut)}</span>
    </>
  );
}

/** Header button of an image project: save the picture where the user picks (PNG, JPEG or WebP). */
function ExportImageButton({ disabled, onNotice }: { disabled: boolean; onNotice: (notice: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  // The image just saved: a way to its folder beside the button (#749).
  const [saved, setSaved] = useState<string | null>(null);
  return (
    <>
      <button
        className="button preview-export"
        data-tip={t.preview.exportImageHint}
        disabled={disabled || busy}
        data-testid="preview-export-image"
        onClick={() => {
          setBusy(true);
          setSaved(null);
          window.frameshell.timeline
            .exportImage(SELECTION_TIMELINE)
            .then((path) => {
              if (!path) return;
              setSaved(path);
              onNotice(t.preview.exported(path.split(/[\\/]/).pop() ?? path));
            })
            .catch((error: Error) => onNotice(systemErrorText(error.message) ?? error.message))
            .finally(() => setBusy(false));
        }}
      >
        {t.preview.exportImage}
      </button>
      {saved && (
        <button className="link preview-export-reveal" data-testid="preview-export-reveal" onClick={() => void window.frameshell.timeline.revealExport(saved)}>
          {t.workspace.showInFolder}
        </button>
      )}
    </>
  );
}

/**
 * Header button of a video project (#738): export the timeline as an MP4 where the user picks, with its progress on the
 * button, then the file name, what it left out and "Show file"; File > Export video… does the same.
 */
function ExportVideoButton({ disabled }: { disabled: boolean }) {
  const view = useVideoExport();
  const busy = view.kind === "starting" || view.kind === "running";
  const label =
    view.kind === "starting" ? t.preview.exportStarting : view.kind === "running" ? (view.waiting ? t.preview.exportWaiting : t.preview.exporting(view.percent)) : t.preview.exportVideo;
  return (
    <>
      {view.kind === "done" && (
        <span className="preview-notice" role="status" data-testid="preview-export-done" title={view.output}>
          {[t.preview.exportedVideo(view.file), ...(view.warnings.length > 0 ? [t.preview.exportLeftOut(view.warnings.join("; "))] : [])].join(" ")}{" "}
          <button className="link" onClick={() => videoExport.reveal(view.output)}>
            {t.preview.showExport}
          </button>
        </span>
      )}
      {view.kind === "failed" && (
        <span className="preview-notice is-error" role="alert" title={view.message}>
          {t.preview.exportFailed(view.message)}
        </span>
      )}
      <button
        className={busy ? "button preview-export" : "button preview-export is-idle"}
        data-tip={t.preview.exportVideoHint(EXPORT_VIDEO_SHORTCUT)}
        aria-label={label}
        disabled={disabled || busy}
        aria-busy={busy || undefined}
        data-testid="preview-export-video"
        onClick={() => void videoExport.start()}
      >
        {/* A narrow preview shows the icon alone, so the duration keeps its room (#745). */}
        <svg className="preview-export-icon" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 2v8M4.5 6.5 8 10l3.5-3.5M3 13h10" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <span className="preview-export-text">{label}</span>
      </button>
    </>
  );
}

/**
 * Typing targets keep their keys. Monaco may type through an EditContext on
 * a plain div, so its whole subtree counts. Elements of any project window
 * (a detached panel's come from its own realm).
 */
function editable(target: EventTarget | null): boolean {
  const element = elementOf(target);
  if (!element) return false;
  return (
    element.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName) ||
    element.closest(".monaco-editor, .xterm") !== null ||
    ("editContext" in element && (element as { editContext?: unknown }).editContext != null)
  );
}
