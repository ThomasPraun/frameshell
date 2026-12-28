import type {
  ClipDiff,
  MatteStateInfo,
  OperationResult,
} from "@frameshell/protocol";
import { type Clip, MARKER_LABEL_MAX } from "@frameshell/schema";
import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  EditOptions,
  HistoryCommand,
  TimelineEdit,
  TitleKind,
} from "../../../shared/api.js";
import { turnsKey } from "../angles/model.js";
import { useGroupsTurns } from "../angles/useTurns.js";
import { askItems, openAskMenu } from "../ask/ask-agent.js";
import { candidateTracks, mixStart } from "../audition/model.js";
import { auditionDialog } from "../audition/store.js";
import { revealItem } from "../file-commands.js";
import { diffCounts, labelText, undoneTitle } from "../history/model.js";
import { editsText, handleTimelineHistory } from "../history-commands.js";
import { rich, t } from "../i18n.js";
import { isMac, panelShortcut, shortcutLabel } from "../shortcuts.js";
import { elementOf, listenEverywhere, windowOf } from "../windows.js";
import { useEntryTitle, useHistoryDiff } from "../history/useHistory.js";
import { showSide, useReview } from "../review/store.js";
import { useProposalMarks } from "../review/useProposalMarks.js";
import { sourceSeconds } from "../preview/program.js";
import { transport } from "../preview/transport.js";
import {
  useAssets,
  useNestedViews,
  useProjectFormats,
  useProjectKind,
} from "../preview/useProgram.js";
import { useClipRenders } from "../preview/useClipRenders.js";
import { withRenders } from "../timeline/render-marks.js";
import { canOpenFiles, openInEditor } from "../editor-opener.js";
import { useMatteStatus } from "../preview/useSubjectMattes.js";
import { isImagePath } from "../../../shared/image-files.js";
import { trackSolo, useTrackSolo } from "../timeline/track-solo.js";
import {
  SELECTION_TIMELINE,
  type SelectedScene,
  revealSeek,
  selectSeek,
  selection,
  useSelection,
} from "../selection.js";
import {
  type CueBox,
  cueBoxAt,
  cueBoxes,
  cueSelection,
} from "../subtitles/model.js";
import {
  type SubtitlesState,
  useSubtitles,
} from "../subtitles/useSubtitles.js";
import {
  type DragPreview,
  type EditCommand,
  type Grab,
  type SnapPoint,
  bladeTime,
  commandEdits,
  commandOptions,
  dragEdits,
  dragPreview,
  gapAt,
  gapEdit,
  grabAt,
  historyShortcut,
  snapPoints,
  splitEdit,
  withStarts,
} from "../timeline/edit.js";
import {
  type ClipBox,
  EMPTY_LAYOUT,
  type MarkerBox,
  RULER_HEIGHT,
  type SceneBox,
  type TimelineLayout,
  type TrackRow,
  clampScroll,
  contentWidth,
  fitContentZoom,
  fitZoom,
  formatDuration,
  formatTimecode,
  layoutTimeline,
  markedFormats,
  markerAt,
  onMarkerLane,
  sceneAt,
  zoomAround,
  zoomLimits,
} from "../timeline/layout.js";
import {
  type MatteBadge,
  matteBadge,
  plateChoices,
} from "../timeline/matte.js";
import { MediaCache } from "../timeline/media.js";
import {
  DEFAULT_THEME,
  type DragGhost,
  type TimelineTheme,
  type TurnStroke,
  clipBadges,
  paintTimeline,
} from "../timeline/paint.js";
import { useSceneSpans } from "../timeline/scenes.js";
import {
  type EdgeHit,
  edgeAt,
  transitionRemove,
  transitionSet,
} from "../timeline/transitions.js";
import {
  addToTimeline,
  droppedRanges,
  carriesMedia,
  droppedMedia,
  onMediaAdded,
} from "../timeline/media-drag.js";
import {
  type PaintMode,
  clearEdit,
  laneAt,
  paintEdits,
  shotSpans,
  unpaintEdits,
} from "../timeline/turn-lanes.js";
import { timelineSnapshot, useTimelineView } from "../timeline/useTimelineView.js";
import { type CopiedClips, clipClipboard, copyClips, duplicateEdits, pasteEdits } from "../timeline/clipboard.js";
import { useTranscripts } from "../transcript/useTranscripts.js";
import { uiLink } from "../ui-link.js";
import { type MenuItem, contextMenu } from "./ContextMenu.js";
import { DetachButton } from "./DetachControls.js";
import { PanelHeader } from "./PanelHeader.js";
import { shortcutsDialog } from "./ShortcutsDialog.js";
import { TimelineTools } from "./TimelineTools.js";
import { TRANSCRIPT_SHORTCUT } from "./TranscriptView.js";
import { showSidebarView } from "../sidebar-request.js";
import { useIdea } from "../idea.js";

/** Timeline the panel follows: the one selections name, the project's `main` until timelines can be switched. */
const TIMELINE = SELECTION_TIMELINE;
/** Zoom step of the buttons and `+`/`-` keys. */
const ZOOM_STEP = 1.5;
/** User Timing entry of one paint; read by the performance e2e test and DevTools. */
const PAINT_MEASURE = "timeline-paint";
/** Seconds into a new text at which its entrance is over: the playhead goes there so the text is in sight. */
const TEXT_SHOWN_S = 1.5;
/** A press becomes a drag past this many px: a click on a clip never nudges it. */
const DRAG_THRESHOLD_PX = 3;
/** Edges snap to targets within this many px. */
const SNAP_PX = 8;
/** Status line messages fade after this long. */
const STATUS_MS = 6_000;
/** Delete and ripple delete as menus show their keys (Backspace works too). */
const DELETE_KEY = shortcutLabel("Delete");
const RIPPLE_DELETE_KEY = shortcutLabel("Shift+Delete");

/** Scroll and zoom, kept outside React state: they change every frame while scrolling. */
interface ViewState {
  pxPerSecond: number;
  /**
   * Until the user zooms the timeline keeps fitting the panel: `"panel"` (the start) shows at least a minute,
   * `"content"` ("Zoom to fit", the 0 key) fits the clips themselves; false once zoomed by hand.
   */
  fit: false | "panel" | "content";
  scrollLeft: number;
  scrollTop: number;
  width: number;
  height: number;
}

/** Pointer gesture in progress on the lanes. */
type Gesture =
  | { kind: "scrub"; pointer: number }
  /** Drag over an angle's turn lane: paints who speaks over the time swept. */
  | {
      kind: "paint";
      pointer: number;
      row: TrackRow;
      angle: string;
      time: number;
      clientX: number;
      moving: boolean;
    }
  /** Drag over empty lane space: selects the time range swept. */
  | {
      kind: "range";
      pointer: number;
      time: number;
      clientX: number;
      moving: boolean;
    }
  | {
      kind: "clip";
      pointer: number;
      grab: Grab;
      /** Timeline time and client px under the press. */
      time: number;
      clientX: number;
      clientY: number;
      /** Past the drag threshold: a ghost is shown and release sends an edit. */
      moving: boolean;
      preview: DragPreview | null;
      /** Edge drags: ripple trim, the panel's mode inverted by Shift at the press. */
      ripple: boolean;
      /** Pressed with Shift on an edge: a click without a drag toggles the clip's selection, as Shift+click does. */
      toggle: boolean;
    };

/** One line of feedback in the header: what an edit did, or why the daemon refused it. */
interface Status {
  text: string;
  tone: "info" | "error";
}

/** Queue one daemon call of the panel; `done` gets its result, null when refused. */
/**
 * On a `Music <rank>` track of `music.candidates`: hear every candidate side by side (ADR 0038), and each in the mix
 * from the playhead, or from where the music starts when the playhead is outside it (#803).
 */
function candidateItems(
  rows: readonly TrackRow[],
  row: TrackRow,
  view: Window,
): MenuItem[] {
  const tracks = candidateTracks(rows, row);
  const from = mixStart(rows, tracks, transport.get().time);
  if (tracks.length === 0 || from === null) return [];
  return [
    {
      label: t.audition.candidatesItem(tracks.length),
      run: () =>
        void auditionDialog.open(
          tracks.map((entry) => entry.file),
          view,
          { tracks, from },
        ),
    },
  ];
}

type RunCall = (
  work: () => Promise<OperationResult | null>,
  done?: (result: OperationResult | null) => void,
  clips?: number,
) => void;

/**
 * Canvas timeline of the project's main timeline (SPEC §10): tracks and clips
 * from the daemon, redrawn live as the agent edits from the terminal, and
 * edited in place. Every edit is one daemon operation by `ui`, saved at once;
 * drags show a ghost and send on release. Clicks select in the shared
 * selection store, which the script editor also reads and sets (scene links,
 * SPEC §5.5); the ruler moves the shared playhead. Keys are listed in
 * {@link KEYS_LABEL}.
 * The playhead is the shared transport's (preview/transport.ts): it moves while the preview
 * plays (the lanes follow it), and the ruler scrubs it.
 */
export function TimelinePanel({
  collapsed,
  onToggle,
  onShowTranscript,
  detached = false,
  onDetach,
  onOpenFile,
}: {
  collapsed: boolean;
  /** Collapse or expand; absent in the timeline's own window, which does not collapse. */
  onToggle?: () => void;
  /** Open the transcript view: the header's "Transcript" button. */
  onShowTranscript?: () => void;
  /** The panel is in its own window (ADR 0012). */
  detached?: boolean;
  /** Move the panel to its own window, or dock it back while `detached`. */
  onDetach?: () => void;
  /** Open a project file in the editor: the timeline's own file when it cannot be read (#757). */
  onOpenFile?: (path: string) => void;
}) {
  const { view, error, rejection, dismissRejection } =
    useTimelineView(TIMELINE);
  /** A video made from an idea: its empty state speaks of the brief, not of footage (#752). */
  const idea = useIdea();
  const scenes = useSceneSpans(TIMELINE, view?.revision ?? null);
  const [status, setStatus] = useState<Status | null>(null);
  useEffect(
    () =>
      onMediaAdded((line) =>
        setStatus(
          line.text
            ? { tone: line.error ? "error" : "info", text: line.text }
            : null,
        ),
      ),
    [],
  );
  // Program tracks whose turn lanes are open, and the turns they draw (measured again when anything they hear changes).
  const [lanesOpen, setLanesOpen] = useState<ReadonlySet<string>>(new Set());
  const { sources, hashes } = useTranscripts();
  const wanted = useMemo(() => {
    const groups = new Map<string, string>();
    for (const track of view?.tracks ?? []) {
      if (track.kind !== "program" || !lanesOpen.has(track.id) || !track.group)
        continue;
      const group = view?.groups?.find(
        (candidate) => candidate.id === track.group,
      );
      if (group)
        groups.set(
          group.id,
          turnsKey(group.angles, sources, hashes, group.mics, group.painted),
        );
    }
    return groups;
  }, [view, lanesOpen, sources, hashes]);
  const measured = useGroupsTurns(wanted, true);
  const turnLanes = useMemo(
    () => ({
      open: lanesOpen,
      turns: new Map(
        [...measured].map(([group, found]) => [group, found.turns]),
      ),
    }),
    [lanesOpen, measured],
  );
  const assets = useAssets(view?.revision ?? null);
  // A nested clip's handles are its timeline's seconds outside the window (ADR 0018 decision 5).
  const nested = useNestedViews(view ?? null);
  const transitions = useMemo(
    () => ({
      sourceDuration: (clip: Clip) =>
        assets ? sourceSeconds(clip, assets, nested) : undefined,
    }),
    [assets, nested],
  );
  const renders = useClipRenders(view ?? null, nested);
  const layout = useMemo(
    () =>
      view
        ? withRenders(
            layoutTimeline(view, scenes, turnLanes, transitions),
            renders,
            t.timeline.renderFailed,
          )
        : null,
    [view, scenes, turnLanes, transitions, renders],
  );
  const empty = layout !== null && layout.clipCount === 0;
  const mattes = useMatteStatus(view ?? null, nested, assets);
  const toggleLanes = useCallback(
    (track: string) =>
      setLanesOpen((open) => {
        const next = new Set(open);
        if (!next.delete(track)) next.add(track);
        return next;
      }),
    [],
  );
  const turnsError =
    [...measured.values()].find((found) => found.error !== null)?.error ?? null;
  /** Edits, undo and redo run one after another, in the order they were made. */
  const queue = useRef<Promise<void>>(Promise.resolve());
  const fpsRef = useRef(30);
  fpsRef.current = view?.fps ?? 30;

  /**
   * Queue daemon calls, one at a time; a refusal shows the daemon's message.
   * `clips` is how many clips the call edits, for the status line.
   */
  const run = useCallback<RunCall>((work, done, clips = 1) => {
    queue.current = queue.current.then(async () => {
      try {
        const result = await work();
        setStatus(result ? describe(result, fpsRef.current, clips) : null);
        done?.(result);
      } catch (error) {
        setStatus({ tone: "error", text: (error as Error).message });
        done?.(null);
      }
    });
  }, []);

  const undoRedo = useCallback(
    (direction: HistoryCommand) =>
      run(
        async () => {
          const result = await window.frameshell.timeline[direction](TIMELINE);
          if (!result)
            setStatus({
              tone: "info",
              text:
                direction === "undo"
                  ? t.timeline.nothingToUndo
                  : t.timeline.nothingToRedo,
            });
          return result;
        },
        (result) => {
          // Say what came back or went, as History names it (#748: "Undo saved" said nothing).
          const target = result?.operation.args["target"];
          if (typeof target !== "string") return;
          window.frameshell.history.list(TIMELINE).then(
            (history) => {
              const title = undoneTitle(history.transactions, target);
              if (title)
                setStatus({
                  tone: "info",
                  text:
                    direction === "undo"
                      ? t.timeline.undone(title)
                      : t.timeline.redone(title),
                });
            },
            () => {},
          );
        },
      ),
    [run],
  );

  // Undo and redo anywhere in the window but text fields: their keys here, the Edit menu's items via App.
  // A key handled here is prevented, so it never also reaches the menu; one in a text field is left to the field.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const command = event.defaultPrevented
        ? null
        : historyShortcut(event, isMac);
      if (!command || editsText(event.target)) return;
      event.preventDefault();
      undoRedo(command);
    };
    const offKeys = listenEverywhere("keydown", onKey);
    const off = handleTimelineHistory(undoRedo);
    return () => {
      offKeys();
      off();
    };
  }, [undoRedo]);

  // A scene picked on the band follows its words or its clips when a cut, a new take or a move shifts them.
  useEffect(() => {
    const picked = selection.get().scene;
    if (!picked) return;
    const box = scenes.find(
      (candidate) =>
        candidate.script === picked.script && candidate.slug === picked.slug,
    );
    selection.retainScene(
      box
        ? { range: { from: box.start, to: box.end }, clips: box.clips }
        : null,
    );
  }, [scenes]);

  // The History panel's pick, marked on the lanes: what that transaction or operation did.
  const { history } = useSelection();
  const { diff } = useHistoryDiff(TIMELINE, history, view?.revision ?? null);
  const proposed = useProposalMarks(TIMELINE);
  const proposalLabel = useReview().proposal?.label ?? null;
  const historyTitle = useEntryTitle(TIMELINE, history);
  // A History pick wins over the proposal's marks (After, ADR 0019); a proposal that arrives after the pick clears it,
  // so the agent's new changes are what the lanes mark (#754).
  const proposalTx = proposed?.tx ?? null;
  const seenProposal = useRef<string | null>(null);
  useEffect(() => {
    if (
      proposalTx !== null &&
      proposalTx !== seenProposal.current &&
      selection.get().history !== null
    )
      selection.clear();
    seenProposal.current = proposalTx;
  }, [proposalTx]);
  const marks =
    history !== null
      ? diff?.target === history
        ? diff.clips
        : null
      : (proposed?.marks ?? null);

  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(null), STATUS_MS);
    return () => clearTimeout(timer);
  }, [status]);

  return (
    <>
      <PanelHeader
        actions={
          onDetach && (
            <DetachButton
              name={t.workspace.timeline.toLowerCase()}
              detached={detached}
              onClick={onDetach}
              testId="timeline-detach"
            />
          )
        }
        onCollapse={onToggle}
        collapseLabel={
          collapsed ? t.timeline.showTimeline : t.timeline.hideTimeline
        }
        collapseKey={panelShortcut("timeline")}
        collapseSide={collapsed ? "up" : "down"}
      >
        <span className="panel-title">{t.workspace.timeline}</span>
        <span className="panel-meta">{TIMELINE}</span>
        <span
          className={`timeline-status${status?.tone === "error" || (!status && turnsError) ? " timeline-status-error" : ""}`}
          role="status"
          aria-live="polite"
        >
          {status?.text ??
            (turnsError ? t.timeline.turnsFailed(turnsError) : "")}
        </span>
        {history !== null ? (
          <DiffLegend target={history} title={historyTitle} marks={marks} />
        ) : (
          proposed && (
            <DiffLegend
              target={proposed.tx}
              title={
                proposalLabel ? labelText(proposalLabel) : t.review.untitled
              }
              marks={proposed.marks}
              onStop={() => showSide("before")}
            />
          )
        )}
        {onShowTranscript && (
          <button
            className="link"
            aria-label={t.timeline.showTranscript}
            data-tip={t.timeline.transcriptTitle(TRANSCRIPT_SHORTCUT)}
            onClick={onShowTranscript}
          >
            {t.workspace.transcript}
          </button>
        )}
        {view && layout && (
          <span className="panel-meta timeline-summary">
            {`${t.workspace.clips(layout.clipCount)}, ${formatTimecode(layout.duration, view.fps)}`}
          </span>
        )}
      </PanelHeader>
      {!collapsed && rejection && (
        <div className="editor-notice is-error timeline-rejection" role="alert">
          <span>
            {t.timeline.rejected(
              rejection.timeline,
              rejection.reason,
              rejection.preserved,
              rejection.message,
            )}
          </span>
          <button className="link" onClick={dismissRejection}>
            {t.timeline.dismiss}
          </button>
        </div>
      )}
      {!collapsed && (
        <TimelineCanvas
          layout={layout}
          fps={view?.fps ?? 30}
          revision={view?.revision ?? null}
          diff={marks}
          onStatus={setStatus}
          run={run}
          onHistory={undoRedo}
          lanesOpen={lanesOpen}
          onToggleLanes={toggleLanes}
          mattes={mattes}
          overlay={
            error && !view ? (
              <TimelineUnreadable error={error} onOpenFile={onOpenFile} />
            ) : empty || (layout && layout.rows.length === 0) ? (
              <p>
                {idea
                  ? rich(t.timeline.emptyIdea, { brief: <code>brief.md</code> })
                  : rich(t.timeline.emptyHint, {
                      assets: <code>assets/</code>,
                    })}
              </p>
            ) : null
          }
        />
      )}
    </>
  );
}

/** Project-relative file of the timeline this panel shows. */
const TIMELINE_FILE = `timelines/${TIMELINE}.json`;

/**
 * The timeline could not be read (#757): a sentence instead of the daemon's validation dump (kept under Details), and
 * the ways out: open the file to fix it, or History to go back to an earlier version.
 */
function TimelineUnreadable({
  error,
  onOpenFile,
}: {
  error: string;
  onOpenFile: ((path: string) => void) | undefined;
}) {
  // The daemon names the file by its full path, with backslashes on Windows.
  const file = error.replaceAll("\\", "/").includes(TIMELINE_FILE);
  return (
    <div
      className="timeline-error"
      role="alert"
      data-testid="timeline-unreadable"
    >
      <p>{file ? t.timeline.unreadable(TIMELINE_FILE) : t.timeline.notShown}</p>
      <details>
        <summary>{t.timeline.details}</summary>
        <pre>{error}</pre>
      </details>
      <div className="timeline-error-actions">
        {file && onOpenFile && (
          <button
            className="button"
            data-testid="timeline-open-file"
            onClick={() => onOpenFile(TIMELINE_FILE)}
          >
            {t.timeline.openTimelineFile}
          </button>
        )}
        <button
          className="button"
          data-testid="timeline-show-history"
          onClick={() => showSidebarView("history")}
        >
          {t.timeline.showHistory}
        </button>
      </div>
    </div>
  );
}

/** Screen-reader summary of the lanes' mouse and keyboard controls. */
const KEYS_LABEL = t.timeline.keysLabel(isMac);

/** Side of a track header's sound and picture switches, px (styles.css `.track-toggle`). */
const TOGGLE_SIZE = 18;

function TimelineCanvas({
  layout,
  fps,
  revision,
  diff,
  overlay,
  onStatus,
  run,
  onHistory,
  lanesOpen,
  onToggleLanes,
  mattes,
}: {
  layout: TimelineLayout | null;
  fps: number;
  revision: number | null;
  /** Marks of the history entry selected in the History panel; null when none. */
  diff: readonly ClipDiff[] | null;
  overlay: ReactNode;
  onStatus: (status: Status | null) => void;
  /** The panel's call queue, shared with undo and redo. */
  run: RunCall;
  /** Undo or redo, as their keys do. */
  onHistory: (command: HistoryCommand) => void;
  /** Program tracks whose turn lanes are open (already in `layout`). */
  lanesOpen: ReadonlySet<string>;
  onToggleLanes: (track: string) => void;
  /** `matte.status` of the tracks `behind` a plate (ADR 0032); null before the first read or when no track is. */
  mattes: readonly MatteStateInfo[] | null;
}) {
  const image = useProjectKind() === "image";
  const canvas = useRef<HTMLCanvasElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const sizer = useRef<HTMLDivElement>(null);
  const heads = useRef<HTMLDivElement>(null);
  const state = useRef<ViewState>({
    pxPerSecond: 10,
    fit: "panel",
    scrollLeft: 0,
    scrollTop: 0,
    width: 0,
    height: 0,
  });
  const frame = useRef(0);
  /** Window whose `requestAnimationFrame` gave {@link frame}: the canvas's own (ADR 0012), so a cancel reaches it. */
  const frameView = useRef<Window>(window);
  const paints = useRef(0);
  const theme = useRef<TimelineTheme>(DEFAULT_THEME);
  const {
    clips: selectedClips,
    range,
    spans,
    reveal,
    track: selectedTrack,
    scene: selectedScene,
  } = useSelection();
  const selected = useMemo(() => new Set(selectedClips), [selectedClips]);
  const projectFormats = useProjectFormats();
  /** Formats other than the primary: a clip with an override in one is marked (ADR 0027). */
  const formats = useMemo(
    () => new Set(projectFormats.slice(1).map((format) => format.id)),
    [projectFormats],
  );
  const subtitles = useSubtitles();
  const cues = useMemo(
    () =>
      new Map(
        subtitles.tracks.map(
          (track) => [track.track, cueBoxes(track, subtitles.fps)] as const,
        ),
      ),
    [subtitles],
  );
  const [snapping, setSnapping] = useState(true);
  const gesture = useRef<Gesture | null>(null);
  /** Ghost drawn from a drag until the daemon's new revision shows the clip there. */
  const ghost = useRef<{ drag: DragGhost; until: number | null } | null>(null);
  /** Stroke being painted on a turn lane; the lanes keep showing it until the daemon's new revision does. */
  const stroke = useRef<{ stroke: TurnStroke; until: number | null } | null>(
    null,
  );
  /** Edge drags ripple trim (R; Shift held at the press inverts it for that drag). */
  const [rippling, setRippling] = useState(false);
  /** Blade tool (B): a click cuts the clip under the pointer there, instead of selecting it. */
  const [bladeOn, setBlade] = useState(false);
  const blade = bladeOn && !image;
  /** Where the blade would cut, canvas px: a line over the lanes. */
  const [bladeX, setBladeX] = useState<number | null>(null);
  /**
   * Nudges sent but not yet shown: where they put each clip, how many calls
   * are pending, and the latest revision they produced.
   */
  const inFlight = useRef<{
    starts: Map<string, number>;
    pending: number;
    until: number;
  } | null>(null);
  const latest = useRef({
    layout,
    fps,
    selected,
    range,
    spans,
    revision,
    snapping,
    rippling,
    diff,
    cues,
    selectedTrack,
    selectedScene,
    formats,
  });
  latest.current = {
    layout,
    fps,
    selected,
    range,
    spans,
    revision,
    snapping,
    rippling,
    diff,
    cues,
    selectedTrack,
    selectedScene,
    formats,
  };
  const lanesEl = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{
    row: TrackRow;
    clip: ClipBox;
    x: number;
    y: number;
  } | null>(null);
  /** Track whose header shows a name input (track menu "Rename track"). */
  const [renaming, setRenaming] = useState<string | null>(null);
  /** Marker name input over the marker lane (ruler menu): a new marker at `at`, or `marker` renamed; `x` in canvas px. */
  const [naming, setNaming] = useState<{
    marker: MarkerBox | null;
    at: number;
    x: number;
  } | null>(null);
  const [dragging, setDragging] = useState<{
    preview: DragPreview;
    x: number;
    y: number;
  } | null>(null);

  /** Forget nudges in flight once none is pending and the shown timeline has their last revision. */
  const settleNudges = useCallback(() => {
    const flight = inFlight.current;
    if (
      flight &&
      flight.pending === 0 &&
      (latest.current.revision ?? -1) >= flight.until
    )
      inFlight.current = null;
  }, []);

  const draw = useCallback(() => {
    frame.current = 0;
    const element = canvas.current;
    const context = element?.getContext("2d");
    const {
      layout: current,
      fps: rate,
      selected: chosen,
      range: words,
      spans: personSpans,
      diff: marks,
      cues: subtitleCues,
      selectedTrack: track,
      selectedScene: chosenScene,
      formats: marked,
    } = latest.current;
    const at = transport.get().time;
    const view = state.current;
    if (!element || !context || view.width === 0) return;
    const ratio =
      (element.ownerDocument.defaultView ?? window).devicePixelRatio || 1;
    const pixelWidth = Math.round(view.width * ratio);
    const pixelHeight = Math.round(view.height * ratio);
    if (element.width !== pixelWidth || element.height !== pixelHeight) {
      element.width = pixelWidth;
      element.height = pixelHeight;
      element.style.width = `${view.width}px`;
      element.style.height = `${view.height}px`;
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const started = performance.now();
    const drag = ghost.current?.drag;
    const { mediaDrawn } = paintTimeline(context, {
      layout: current ?? EMPTY_LAYOUT,
      viewport: view,
      fps: rate,
      playhead: at,
      theme: theme.current,
      media: mediaRef.current!,
      selected: chosen,
      ...(marks ? { diff: marks } : {}),
      range: words,
      spans: personSpans,
      subtitles: subtitleCues,
      selectedTrack: track,
      selectedScene: chosenScene,
      ...(drag ? { drag } : {}),
      stroke: stroke.current?.stroke ?? null,
      formats: marked,
    });
    performance.measure(PAINT_MEASURE, { start: started });
    // User Timing buffers are unbounded: keep only recent paints.
    if (++paints.current % 500 === 0) performance.clearMeasures(PAINT_MEASURE);
    if (heads.current)
      heads.current.style.transform = `translateY(${-view.scrollTop}px)`;
    // Written per paint, outside React: tests and DevTools see when waveforms or thumbnails arrive.
    element.parentElement?.setAttribute("data-media-drawn", String(mediaDrawn));
    // Scroll, zoom and resize all repaint: the agent's `ui_state.visible` follows (throttled there).
    uiLink.changed();
  }, []);

  const schedule = useCallback(() => {
    if (frame.current) return;
    frameView.current = canvas.current?.ownerDocument.defaultView ?? window;
    frame.current = frameView.current.requestAnimationFrame(draw);
  }, [draw]);

  const mediaRef = useRef<MediaCache | null>(null);
  mediaRef.current ??= new MediaCache(window.frameshell.media, schedule);
  useEffect(() => () => mediaRef.current?.dispose(), []);

  /** Apply zoom/scroll limits for the current layout and size, then sync the native scroller. */
  const settle = useCallback(() => {
    const view = state.current;
    const duration = latest.current.layout?.duration ?? 0;
    const limits = zoomLimits(duration, view.width, latest.current.fps);
    view.pxPerSecond =
      view.fit === "content"
        ? fitContentZoom(duration, view.width, latest.current.fps)
        : view.fit === "panel"
          ? fitZoom(duration, view.width)
          : Math.min(limits.max, Math.max(limits.min, view.pxPerSecond));
    const width = contentWidth(duration, view.pxPerSecond, view.width);
    const height = Math.max(
      latest.current.layout?.height ?? RULER_HEIGHT,
      view.height,
    );
    if (sizer.current) {
      sizer.current.style.width = `${width}px`;
      sizer.current.style.height = `${height}px`;
    }
    view.scrollLeft = clampScroll(
      view.scrollLeft,
      duration,
      view.pxPerSecond,
      view.width,
    );
    view.scrollTop = Math.min(
      view.scrollTop,
      Math.max(0, height - view.height),
    );
    const box = scroller.current;
    if (
      box &&
      (box.scrollLeft !== view.scrollLeft || box.scrollTop !== view.scrollTop)
    ) {
      box.scrollLeft = view.scrollLeft;
      box.scrollTop = view.scrollTop;
    }
    schedule();
  }, [schedule]);

  const zoom = useCallback(
    (factor: number, anchorX = state.current.width / 2) => {
      const view = state.current;
      const duration = latest.current.layout?.duration ?? 0;
      // The native scroller may have moved since its last scroll event: anchor on where it is now.
      if (scroller.current) view.scrollLeft = scroller.current.scrollLeft;
      const next = zoomAround(
        view,
        factor,
        anchorX,
        zoomLimits(duration, view.width, latest.current.fps),
        duration,
      );
      Object.assign(view, next, { fit: false });
      settle();
    },
    [settle],
  );

  const fit = useCallback(() => {
    Object.assign(state.current, { fit: "content", scrollLeft: 0 });
    settle();
  }, [settle]);

  // Redraw synchronously on a new timeline: the change shows in the same frame as the DOM update.
  useLayoutEffect(() => {
    // A revision at or past the one a drag produced shows the clip where its ghost was.
    const pending = ghost.current;
    if (
      pending?.until != null &&
      revision !== null &&
      revision >= pending.until
    )
      ghost.current = null;
    const painting = stroke.current;
    if (
      painting?.until != null &&
      revision !== null &&
      revision >= painting.until
    )
      stroke.current = null;
    settleNudges();
    settle();
    if (frame.current) frameView.current.cancelAnimationFrame(frame.current);
    draw();
  }, [
    layout,
    revision,
    selected,
    range,
    spans,
    diff,
    cues,
    selectedTrack,
    selectedScene,
    formats,
    settle,
    settleNudges,
    draw,
  ]);

  // `ui_state.visible`: read from the live scroll and zoom when published, null once the lanes unmount.
  useEffect(() => {
    uiLink.setViewport(() => {
      const view = state.current;
      if (view.width === 0 || view.pxPerSecond <= 0) return null;
      return {
        from: view.scrollLeft / view.pxPerSecond,
        to: (view.scrollLeft + view.width) / view.pxPerSecond,
      };
    });
    return () => uiLink.setViewport(null);
  }, []);
  // The playhead moves every frame while playing: repaint outside React, and page the lanes to keep it in view.
  useEffect(
    () =>
      transport.subscribe(() => {
        const { time, playing } = transport.get();
        const view = state.current;
        const x = time * view.pxPerSecond - view.scrollLeft;
        // Playing pages ahead; a jump from elsewhere (agent `ui_seek`, preview keys) centers the playhead.
        if (
          gesture.current?.kind !== "scrub" &&
          view.width > 0 &&
          (x < 0 || x > view.width - 16)
        ) {
          view.scrollLeft = Math.max(
            0,
            time * view.pxPerSecond - view.width * (playing ? 0.1 : 0.5),
          );
          settle();
        }
        lanesEl.current?.setAttribute("data-playhead", String(time));
        schedule();
      }),
    [schedule, settle],
  );

  // Keyed on the request, not the selection: the same heading clicked again scrolls again, pruning never scrolls.
  useEffect(() => {
    const box = scroller.current;
    const current = latest.current.layout;
    if (!reveal || !box || !current) return;
    const follow = (clip: { start: number } | null) => {
      const time = revealSeek(reveal, clip, {
        playing: transport.get().playing,
        fps: latest.current.fps,
      });
      if (time !== null) transport.seek(time);
    };
    if (reveal.range) {
      // Selected words (transcript): the playhead goes to their start, even while playing; the lanes scroll to them.
      const { from, to } = reveal.range;
      follow(null);
      const view = state.current;
      view.scrollLeft = box.scrollLeft;
      if (
        from * view.pxPerSecond < view.scrollLeft ||
        to * view.pxPerSecond > view.scrollLeft + view.width
      ) {
        view.scrollLeft = Math.max(0, from * view.pxPerSecond - view.width / 4);
      }
      settle();
      return;
    }
    let row = current.rows.find((candidate) =>
      candidate.clips.some((clip) => clip.id === reveal.clip),
    );
    let clip: { start: number; end: number } | undefined = row?.clips.find(
      (candidate) => candidate.id === reveal.clip,
    );
    // Gone from the timeline (a transaction removed it): look where it was.
    if ((!row || !clip) && reveal.place) {
      const { place } = reveal;
      row = current.rows.find((candidate) => candidate.id === place.track);
      clip = { start: place.start, end: place.end ?? place.start };
    }
    if (!row || !clip) return;
    // The player follows selections made elsewhere: the playhead jumps to the clip (not while playing).
    follow(clip);
    const view = state.current;
    // The DOM is the truth: a scroll made just before (wheel, script) may not have reached `state` (its event is async).
    view.scrollLeft = box.scrollLeft;
    view.scrollTop = box.scrollTop;
    const x0 = clip.start * view.pxPerSecond;
    const x1 = clip.end * view.pxPerSecond;
    if (x0 < view.scrollLeft || x1 > view.scrollLeft + view.width)
      view.scrollLeft = Math.max(0, x0 - view.width / 4);
    const lanes = view.height - current.head;
    const top = row.top - current.head;
    if (top < view.scrollTop || top + row.height > view.scrollTop + lanes)
      view.scrollTop = Math.max(0, top);
    settle();
  }, [reveal, settle]);

  useEffect(() => {
    const style = getComputedStyle(document.documentElement);
    const read = (name: string, fallback: string) =>
      style.getPropertyValue(name).trim() || fallback;
    theme.current = {
      ...DEFAULT_THEME,
      ruler: read("--bg-panel", DEFAULT_THEME.ruler),
      line: read("--line", DEFAULT_THEME.line),
      lineSoft: read("--line-soft", DEFAULT_THEME.lineSoft),
      text: read("--text", DEFAULT_THEME.text),
      textMuted: read("--text-muted", DEFAULT_THEME.textMuted),
      textFaint: read("--text-faint", DEFAULT_THEME.textFaint),
      accent: read("--accent", DEFAULT_THEME.accent),
      danger: read("--danger", DEFAULT_THEME.danger),
      video: read("--track-video", DEFAULT_THEME.video),
      audio: read("--track-audio", DEFAULT_THEME.audio),
      subtitles: read("--track-sub", DEFAULT_THEME.subtitles),
      angles: DEFAULT_THEME.angles.map((fallback, index) =>
        read(`--angle-${index + 1}`, fallback),
      ),
      markers: Object.fromEntries(
        Object.entries(DEFAULT_THEME.markers).map(([name, fallback]) => [
          name,
          read(`--marker-${name}`, fallback),
        ]),
      ) as TimelineTheme["markers"],
      diffAdded: read("--diff-added", DEFAULT_THEME.diffAdded),
      diffMoved: read("--diff-moved", DEFAULT_THEME.diffMoved),
      diffChanged: read("--diff-changed", DEFAULT_THEME.diffChanged),
      fontUi: read("--font-ui", DEFAULT_THEME.fontUi),
      fontMono: read("--font-mono", DEFAULT_THEME.fontMono),
    };
    schedule();
  }, [schedule]);

  // The scroller's client box is the visible lane area: its scrollbars take space from the canvas.
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const measure = () => {
      if (
        state.current.width === box.clientWidth &&
        state.current.height === box.clientHeight
      )
        return;
      state.current.width = box.clientWidth;
      state.current.height = box.clientHeight;
      settle();
    };
    const observer = new (
      box.ownerDocument.defaultView ?? window
    ).ResizeObserver(measure);
    observer.observe(box);
    // Scrollbars appearing or going change the client box without resizing the element.
    observer.observe(sizer.current!);
    return () => observer.disconnect();
  }, [settle]);

  // Ctrl/Cmd + wheel and trackpad pinch (Chromium reports it as ctrl + wheel) zoom at the pointer.
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) {
        // Every track fits: a plain wheel, which would do nothing, moves along the time instead.
        if (
          event.deltaX === 0 &&
          !event.shiftKey &&
          box.scrollHeight <= box.clientHeight &&
          box.scrollWidth > box.clientWidth
        ) {
          event.preventDefault();
          box.scrollLeft +=
            event.deltaY *
            (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1);
        }
        return;
      }
      event.preventDefault();
      const scale = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      zoom(
        Math.exp(-event.deltaY * scale * 0.0025),
        event.clientX - box.getBoundingClientRect().left,
      );
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    return () => box.removeEventListener("wheel", onWheel);
  }, [zoom]);

  // Media derived by ingest (waveforms, thumbnails) appears on the daemon's `asset.changed`, never by polling.
  // Listening first: an event during the initial read is replayed over it.
  useEffect(() => {
    const media = mediaRef.current!;
    const off = window.frameshell.media.onChanged((change) =>
      media.apply(change),
    );
    void media.refresh();
    return off;
  }, []);

  const send = useCallback(
    (
      edits: TimelineEdit[],
      done?: (result: OperationResult | null) => void,
      options: EditOptions = {},
    ) => {
      if (edits.length === 0) {
        done?.(null);
        return;
      }
      // One call per command: main applies its edits as one transaction, one undo step.
      // A stroke over several shots is several ops but one painted turn: the status counts it once.
      const strokes = edits.every((edit) => edit.op === "multicam.paint");
      run(
        () => window.frameshell.timeline.edit(TIMELINE, edits, options),
        done,
        strokes ? 1 : edits.length,
      );
    },
    [run],
  );

  /** Run `kind` on clips `ids` (default: the selection as this render saw it). */
  const command = (
    kind: EditCommand,
    ids: readonly string[] = selectedClips,
  ) => {
    const current = latest.current;
    if (!current.layout) return;
    // Nudges build on those still on their way: a held key moves on from where the last press put the clips.
    const nudging = kind.kind === "nudge";
    const base =
      nudging && inFlight.current
        ? withStarts(current.layout, inFlight.current.starts)
        : current.layout;
    const edits = commandEdits(kind, {
      layout: base,
      selected: ids,
      playhead: transport.get().time,
      fps: current.fps,
    });
    if (edits.length === 0) {
      onStatus({ tone: "info", text: nothingToDo(kind, ids.length > 0) });
      return;
    }
    if (!nudging) {
      send(edits);
      return;
    }
    const flight = (inFlight.current ??= {
      starts: new Map(),
      pending: 0,
      until: -1,
    });
    // On the frame grid, as the daemon stores it: 3-decimal seconds would drift over a long held key.
    for (const edit of edits) {
      if (edit.op === "clip.move" && typeof edit.args.start === "number")
        flight.starts.set(
          edit.args.clip,
          Math.round(edit.args.start * current.fps) / current.fps,
        );
    }
    flight.pending++;
    send(
      edits,
      (result) => {
        if (inFlight.current !== flight) return;
        flight.pending--;
        // Refused: the daemon's timeline is the truth again.
        if (!result) inFlight.current = null;
        else flight.until = Math.max(flight.until, result.revision);
        settleNudges();
      },
      commandOptions(kind, ids),
    );
  };

  /** Move the playhead, scrolling it into view when a key took it off screen. */
  const seek = (seconds: number, reveal: boolean) => {
    const rate = latest.current.fps;
    const time = Math.max(0, Math.round(seconds * rate) / rate);
    transport.seek(time);
    const view = state.current;
    const x = time * view.pxPerSecond;
    if (reveal && (x < view.scrollLeft || x > view.scrollLeft + view.width)) {
      view.scrollLeft = Math.max(0, x - view.width / 2);
      settle();
    }
  };

  const onScroll = () => {
    const box = scroller.current!;
    state.current.scrollLeft = box.scrollLeft;
    state.current.scrollTop = box.scrollTop;
    schedule();
  };

  const cancelDrag = (): boolean => {
    const current = gesture.current;
    gesture.current = null;
    setDragging(null);
    if (current?.kind === "clip" && current.moving) {
      ghost.current = null;
      schedule();
      return true;
    }
    if (current?.kind === "paint") {
      stroke.current = null;
      schedule();
      return current.moving;
    }
    return false;
  };

  /**
   * The editing keys: true when `event` was one, now done. They work with the focus on the lanes and, unlike the keys
   * of {@link onKeyDown}, on the preview, the toolbar or nothing at all (see the window listener below).
   */
  const editKey = (
    event: Pick<
      globalThis.KeyboardEvent,
      "key" | "code" | "shiftKey" | "altKey" | "metaKey" | "ctrlKey"
    >,
  ): boolean => {
    const mod = isMac ? event.metaKey : event.ctrlKey;
    const frames = event.shiftKey ? 10 : 1;
    if (mod && !event.altKey && event.key.toLowerCase() === "k")
      command({ kind: "split" });
    else if (
      mod &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "d" &&
      !image
    )
      duplicateClips();
    else if (event.metaKey || event.ctrlKey || event.altKey) return false;
    else if (event.key === "?") shortcutsDialog.open();
    else if (event.code === "KeyM" && !event.shiftKey) markPlayhead();
    else if (event.code === "KeyB" && !event.shiftKey && !image)
      setBlade((on) => !on);
    else if (event.key === "Escape" && blade && !gesture.current)
      setBlade(false);
    else if (event.code === "KeyS" && !event.shiftKey)
      command({ kind: "split" });
    else if (event.code === "BracketLeft")
      command({ kind: "trim", side: "head" });
    else if (event.code === "BracketRight")
      command({ kind: "trim", side: "tail" });
    else if (event.code === "Comma")
      command({ kind: "nudge", frames: -frames });
    else if (event.code === "Period") command({ kind: "nudge", frames });
    else if (event.key === "Delete" || event.key === "Backspace")
      command({ kind: "delete", ripple: event.shiftKey });
    else return false;
    return true;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const mod = isMac ? event.metaKey : event.ctrlKey;
    // Undo and redo keys bubble on to the panel-wide handler in TimelinePanel.
    if (editKey(event)) {
      event.preventDefault();
      return;
    }
    if (mod && !event.altKey) {
      if (event.key.toLowerCase() === "a" && !event.shiftKey) selectAllClips();
      else return;
    } else if (event.metaKey || event.ctrlKey || event.altKey) {
      return;
    } else if (event.key === "=" || event.key === "+") zoom(ZOOM_STEP);
    else if (event.key === "-") zoom(1 / ZOOM_STEP);
    else if (event.key === "0") fit();
    else if (event.key === "Escape") {
      if (!cancelDrag()) selection.clear();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const step = event.shiftKey ? 1 : 1 / latest.current.fps;
      seek(
        transport.get().time + (event.key === "ArrowLeft" ? -step : step),
        true,
      );
    } else if (event.key === "Home") seek(0, true);
    else if (event.key === "End")
      seek(latest.current.layout?.duration ?? 0, true);
    else if (event.code === "KeyN") setSnapping((on) => !on);
    else if (event.code === "KeyR") setRippling((on) => !on);
    else return;
    event.preventDefault();
  };

  // The editing keys after a click on Play, the picture or a toolbar button: the lanes need not have the focus.
  /** Keep clips `ids` for Paste; the text for the system clipboard, or null when there is nothing to copy. */
  const keepClips = (ids: readonly string[]): string | null => {
    const view = timelineSnapshot(TIMELINE);
    const copied = view && !image ? copyClips(view, ids) : null;
    if (!copied) return null;
    onStatus({ tone: "info", text: t.timeline.copied(copied.clips.length) });
    return clipClipboard.put(copied);
  };

  /** Remove copied clips `ids`, as one "Cut" step. */
  const cutClips = (ids: readonly string[]) =>
    send(
      ids.map((clip) => ({ op: "clip.remove", args: { clip } })),
      undefined,
      { label: clipsLabel("Cut", ids.length) },
    );

  /** Send `edits` that make `copied` again; a single new clip becomes the selection, ready to move. */
  const placeCopies = (
    verb: "Paste" | "Duplicate",
    copied: CopiedClips,
    edits: TimelineEdit[] | null,
  ) => {
    if (!edits) {
      onStatus({ tone: "info", text: t.timeline.noRoomForShot });
      return;
    }
    const { length } = copied.clips;
    send(
      edits,
      (result) => {
        const added = result?.changes.added[0];
        if (length === 1 && added) selection.selectClips([added], "timeline");
      },
      { label: clipsLabel(verb, length) },
    );
  };

  const pasteClips = (copied: CopiedClips, at: number) => {
    const current = latest.current;
    if (current.layout)
      placeCopies(
        "Paste",
        copied,
        pasteEdits(copied, current.layout, at, current.fps),
      );
  };

  const duplicateClips = (ids: readonly string[] = selectedClips) => {
    const current = latest.current;
    const view = timelineSnapshot(TIMELINE);
    const copied = view && copyClips(view, ids);
    if (!copied || !current.layout)
      onStatus({ tone: "info", text: t.timeline.selectClipFirst });
    else
      placeCopies(
        "Duplicate",
        copied,
        duplicateEdits(copied, current.layout, current.fps),
      );
  };

  /** Copy, cut and paste, from their keys and the Edit menu alike: both arrive as clipboard events. */
  const onClipboard = (event: ClipboardEvent) => {
    if (event.defaultPrevented || image || !reachesTimeline(event.target))
      return;
    if (event.type === "paste") {
      const copied = clipClipboard.matching(
        event.clipboardData?.getData("text/plain") ?? "",
      );
      if (!copied) return;
      event.preventDefault();
      pasteClips(copied, transport.get().time);
      return;
    }
    // Text marked in the panel keeps the plain copy.
    if (windowOf(event.target).getSelection()?.toString()) return;
    const text = keepClips(selectedClips);
    if (text === null) return;
    event.preventDefault();
    event.clipboardData?.setData("text/plain", text);
    if (event.type === "cut") cutClips(selectedClips);
  };
  const clipboardRef = useRef(onClipboard);
  clipboardRef.current = onClipboard;
  useEffect(() => {
    const listen = (event: ClipboardEvent) => clipboardRef.current(event);
    const offs = (["copy", "cut", "paste"] as const).map((type) =>
      listenEverywhere(type, listen),
    );
    return () => offs.forEach((off) => off());
  }, []);

  const editKeyRef = useRef(editKey);
  editKeyRef.current = editKey;
  useEffect(
    () =>
      listenEverywhere("keydown", (event) => {
        if (event.defaultPrevented || !reachesTimeline(event.target)) return;
        if (editKeyRef.current(event)) event.preventDefault();
      }),
    [],
  );

  /** Select every clip of known or unknown length (not subtitle cues): the start of a group move. */
  const selectAllClips = () => {
    const ids =
      latest.current.layout?.rows
        .filter((row) => !row.locked)
        .flatMap((row) => row.clips.map((clip) => clip.id)) ?? [];
    if (ids.length > 0) selection.selectClips(ids, "timeline");
  };

  /** Pointer position in the scroller's box, or null over its scrollbars. */
  const locate = (event: PointerEvent) => {
    const box = scroller.current!;
    const rect = box.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    return x >= box.clientWidth || y >= box.clientHeight ? null : { x, y };
  };

  const timeAt = (x: number) =>
    (x + state.current.scrollLeft) / state.current.pxPerSecond;

  /** Media dragged from Files (#738): the timeline takes it, unless this is an image project (layers, not time). */
  const onMediaDragOver = (event: DragEvent) => {
    if (image || !carriesMedia(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  /** Media dropped from Files: on the video or audio track under the pointer from the time there, else where it goes by kind. */
  const onMediaDrop = (event: DragEvent) => {
    if (image || !carriesMedia(event.dataTransfer)) return;
    event.preventDefault();
    const paths = droppedMedia(event.dataTransfer);
    const box = scroller.current;
    const layout = latest.current.layout;
    if (paths.length === 0 || !box || !layout) return;
    const rect = box.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const contentY = event.clientY - rect.top + state.current.scrollTop;
    const row = layout.rows.find(
      (candidate) =>
        contentY >= candidate.top &&
        contentY < candidate.top + candidate.height,
    );
    const target =
      row && (row.kind === "video" || row.kind === "audio")
        ? { track: row.id, start: onGrid(timeAt(x)) }
        : undefined;
    void addToTimeline(paths, target, droppedRanges(event.dataTransfer));
  };

  /** On the frame grid, as a stroke on a turn lane names frames the agent can address. */
  const onGrid = (time: number) =>
    Math.max(0, Math.round(time * latest.current.fps) / latest.current.fps);

  /** What a stroke does by the keys held: Alt marks the angle silent, Shift keeps the others, else it takes the floor. */
  const paintMode = (event: {
    altKey: boolean;
    shiftKey: boolean;
  }): PaintMode => (event.altKey ? "silent" : event.shiftKey ? "add" : "only");

  /** Right-click on a clip edge: add a dissolve or fade there, or take the transition away (on that edge's track only). */
  const edgeItems = (edge: EdgeHit): MenuItem[] => [
    {
      label: t.timeline.addDissolve,
      run: () =>
        send(
          [transitionSet(edge.row, edge.at, { kind: "dissolve" })],
          undefined,
          { label: "Add dissolve" },
        ),
    },
    {
      label: t.timeline.addFade,
      run: () =>
        send([transitionSet(edge.row, edge.at, { kind: "fade" })], undefined, {
          label: "Add fade",
        }),
    },
    {
      label: t.timeline.removeTransition,
      disabled: !edge.hasTransition,
      run: () =>
        send([transitionRemove(edge.row, edge.at)], undefined, {
          label: "Remove transition",
        }),
    },
  ];

  /** Right-click on a turn lane: take what was painted there back to the measured turns. */
  const openLaneMenu = (
    event: MouseEvent,
    hit: NonNullable<ReturnType<typeof laneAt>>,
  ) => {
    event.preventDefault();
    const { row, lane, time } = hit;
    const group = row.group ?? "";
    const shots = shotSpans(row.clips);
    const here = unpaintEdits(group, lane.angle.id, shots, lane.painted, time);
    selection.selectTrack(row.id, "timeline");
    contextMenu.open(
      event.clientX,
      event.clientY,
      [
        ...askItems(),
        {
          label: t.timeline.backToMeasured,
          separated: true,
          disabled: here.length === 0,
          run: () => send(here),
        },
        {
          label: t.timeline.clearAnglePainted(lane.angle.name),
          disabled: lane.painted.length === 0,
          run: () => send([clearEdit(group, lane.angle.id)]),
        },
        {
          label: t.timeline.clearAllPainted,
          disabled: row.lanes.every((other) => other.painted.length === 0),
          run: () => send([clearEdit(group, null)]),
        },
      ],
      windowOf(event.target),
    );
  };

  /**
   * Press on the lanes: the ruler scrubs the playhead; a clip is selected
   * (Shift/Cmd/Ctrl toggles) and may be dragged; empty lane clears, and a
   * drag from there selects the time range it sweeps.
   */
  const onPointerDown = (event: PointerEvent) => {
    const at = locate(event);
    if (event.button !== 0 || !layout || !at) return;
    const box = scroller.current!;
    if (at.y < layout.sceneTop) {
      transport.pause();
      // A marker on its lane takes the playhead exactly to it; the rest of the lane scrubs like the ruler.
      const marker = onMarkerLane(layout, at.y)
        ? markerAt(layout, state.current, at.x, at.y)
        : null;
      if (marker) {
        seek(marker.at, false);
        return;
      }
      gesture.current = { kind: "scrub", pointer: event.pointerId };
      box.setPointerCapture(event.pointerId);
      seek(timeAt(at.x), false);
      return;
    }
    const scene = sceneAt(layout, state.current, at.x, at.y);
    if (scene) {
      pickScene(scene);
      return;
    }
    // Over the band but between spans: nothing under it is visible, so nothing is hit.
    if (at.y < layout.head) {
      selection.clear();
      return;
    }
    const onLane = laneAt(layout, state.current, at.x, at.y);
    if (onLane) {
      gesture.current = {
        kind: "paint",
        pointer: event.pointerId,
        row: onLane.row,
        angle: onLane.lane.angle.id,
        time: onGrid(onLane.time),
        clientX: event.clientX,
        moving: false,
      };
      box.setPointerCapture(event.pointerId);
      return;
    }
    const grab = grabAt(layout, state.current, at.x, at.y);
    if (grab && isLocked(grab.clip.id) && (blade || grab.part !== "body")) {
      onStatus({ tone: "info", text: t.timeline.trackLocked });
      if (blade) return;
    }
    if (grab && blade) {
      splitAt(grab.clip, bladeAt(at.x, event.altKey));
      return;
    }
    if (!grab) {
      const row = layout.rows.find(
        (candidate) =>
          at.y + state.current.scrollTop >= candidate.top &&
          at.y + state.current.scrollTop < candidate.top + candidate.height,
      );
      if (row?.kind === "subtitles") {
        pickSubtitle(row.id, timeAt(at.x));
        return;
      }
      selection.clear();
      gesture.current = {
        kind: "range",
        pointer: event.pointerId,
        time: timeAt(at.x),
        clientX: event.clientX,
        moving: false,
      };
      box.setPointerCapture(event.pointerId);
      return;
    }
    // Shift on an edge may start a ripple trim: whether it toggles the selection waits for the release.
    const toggle =
      event.shiftKey &&
      grab.part !== "body" &&
      !event.metaKey &&
      !event.ctrlKey;
    if ((event.shiftKey || event.metaKey || event.ctrlKey) && !toggle) {
      selection.toggleClip(grab.clip.id, "timeline");
      return;
    }
    // Pressing a selected clip keeps the others selected until release: the press may start a drag.
    if (!toggle && !selected.has(grab.clip.id))
      selection.selectClips([grab.clip.id], "timeline");
    // A clip of a locked track is selected, to see its settings, but never dragged.
    if (isLocked(grab.clip.id)) return;
    gesture.current = {
      kind: "clip",
      pointer: event.pointerId,
      grab,
      time: timeAt(at.x),
      clientX: event.clientX,
      clientY: event.clientY,
      moving: false,
      preview: null,
      ripple: latest.current.rippling !== event.shiftKey,
      toggle,
    };
    box.setPointerCapture(event.pointerId);
    setHover(null);
  };

  /** Whether clip `id` is on a locked track. */
  const isLocked = (id: string) =>
    latest.current.layout?.rows.some(
      (row) => row.locked && row.clips.some((clip) => clip.id === id),
    ) ?? false;

  /** Hold the frame of `clip` at `at`, or play the clip backwards; both make a file first, so say what is going on. */
  const derive = async (clip: ClipBox, at: number | null) => {
    onStatus({
      tone: "info",
      text: at === null ? t.timeline.reversing : t.timeline.freezing,
    });
    try {
      if (at === null) await window.frameshell.timeline.reverse(TIMELINE, clip.id);
      else
        selection.selectClips(
          [await window.frameshell.timeline.freeze(TIMELINE, clip.id, at)],
          "timeline",
        );
      onStatus({
        tone: "info",
        text: at === null ? t.timeline.reversed : t.timeline.frozen,
      });
    } catch (failure) {
      onStatus({ tone: "error", text: (failure as Error).message });
    }
  };

  /** Take the shake out of `clip`; its steady copy takes a while, so say what is going on. */
  const stabilize = async (clip: ClipBox) => {
    onStatus({ tone: "info", text: t.timeline.stabilizing });
    try {
      const zoom = await window.frameshell.timeline.stabilize(TIMELINE, clip.id, "normal");
      onStatus({ tone: "info", text: t.timeline.stabilized(Math.round((zoom - 1) * 100)) });
    } catch (failure) {
      onStatus({ tone: "error", text: (failure as Error).message });
    }
  };

  /** Time the blade cuts at under canvas `x`: snapped like a dragged edge (Alt inverts), on the frame grid. */
  const bladeAt = (x: number, invert: boolean) => {
    const current = latest.current;
    const snap = current.layout && current.snapping !== invert;
    return bladeTime(
      timeAt(x),
      snap
        ? snapPoints(current.layout!, transport.get().time, new Set())
        : [],
      SNAP_PX / state.current.pxPerSecond,
      current.fps,
    );
  };

  /** Split one clip at `at`; says so when that is not inside it. */
  const splitAt = (clip: ClipBox, at: number) => {
    const edits = splitEdit(clip, at, latest.current.fps);
    if (edits.length === 0)
      onStatus({ tone: "info", text: t.timeline.nothingToChange });
    else send(edits);
  };

  /** A scene span of the band pressed: its time range is selected, with the scene and its clips (Chat about this names `<script>#<slug>`). */
  const pickScene = (scene: SceneBox) =>
    selection.selectScene(
      { script: scene.script, slug: scene.slug, title: scene.title },
      scene.clips,
      {
        range: { from: scene.start, to: scene.end },
        origin: "timeline",
      },
    );

  /** A subtitle lane pressed at `time`: its cue's words (the playhead goes there), else the track alone. */
  const pickSubtitle = (track: string, time: number) => {
    const box = cueBoxAt(latest.current.cues.get(track) ?? [], time);
    const picked = box
      ? cueSelection(box.cue, subtitles.fps, subtitles.transcriptOf)
      : null;
    if (picked && picked.words.length > 0)
      selection.selectWords(picked.words, picked.range, "timeline", {
        reveal: true,
        track,
      });
    else selection.selectTrack(track, "timeline");
  };

  /** Add a subtitle track following `track`, or else the likeliest track, then select it for its style. */
  const addSubtitles = (track?: string) => {
    const follows =
      track ?? subtitleSource(latest.current.layout, selectedClips, subtitles);
    if (!follows) {
      onStatus({ tone: "info", text: t.timeline.addTrackFirst });
      return;
    }
    send(
      [
        {
          op: "track.add",
          args: {
            kind: "subtitles",
            follows,
            style: { preset: "big-keyword" },
          },
        },
      ],
      (result) => {
        const added = result?.changes.added[0];
        if (added) selection.selectTrack(added, "timeline");
      },
    );
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!layout) return;
    const rect = scroller.current!.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const current = gesture.current;
    if (current?.kind === "scrub") {
      seek(timeAt(x), false);
      return;
    }
    if (current?.kind === "paint") {
      if (
        !current.moving &&
        Math.abs(event.clientX - current.clientX) < DRAG_THRESHOLD_PX
      )
        return;
      current.moving = true;
      stroke.current = {
        stroke: {
          row: current.row.id,
          angle: current.angle,
          from: current.time,
          to: onGrid(timeAt(x)),
          mode: paintMode(event),
        },
        until: null,
      };
      schedule();
      return;
    }
    if (current?.kind === "range") {
      if (
        !current.moving &&
        Math.abs(event.clientX - current.clientX) < DRAG_THRESHOLD_PX
      )
        return;
      current.moving = true;
      // Frame grid, inside the timeline: a range names frames the agent can address.
      const rate = latest.current.fps;
      const onGrid = (time: number) =>
        Math.min(layout.duration, Math.max(0, Math.round(time * rate) / rate));
      const [a, b] = [onGrid(current.time), onGrid(timeAt(x))];
      selection.selectRange(
        { from: Math.min(a, b), to: Math.max(a, b) },
        "timeline",
      );
      return;
    }
    if (current?.kind === "clip") {
      const travel = Math.max(
        Math.abs(event.clientX - current.clientX),
        Math.abs(event.clientY - current.clientY),
      );
      if (!current.moving && travel < DRAG_THRESHOLD_PX) return;
      current.moving = true;
      const view = state.current;
      // Alt inverts snapping for this drag position.
      const snap = latest.current.snapping !== event.altKey;
      // A body drag of a selected clip moves the whole selection; none of it snaps to itself.
      const group =
        current.grab.part === "body" &&
        latest.current.selected.has(current.grab.clip.id)
          ? [...latest.current.selected]
          : [];
      const exclude = new Set([current.grab.clip.id, ...group]);
      const preview = dragPreview({
        layout,
        grab: current.grab,
        delta: timeAt(x) - current.time,
        y: y + view.scrollTop,
        fps: latest.current.fps,
        snap: snap
          ? {
              points: snapPoints(layout, transport.get().time, exclude),
              tolerance: SNAP_PX / view.pxPerSecond,
            }
          : null,
        ripple: current.ripple,
        group,
      });
      current.preview = preview;
      ghost.current = { drag: toGhost(preview), until: null };
      setDragging({ preview, x, y });
      schedule();
      return;
    }
    const grab = grabAt(layout, state.current, x, y);
    if (blade) {
      scroller.current!.style.cursor = grab ? "crosshair" : "";
      setBladeX(
        grab
          ? bladeAt(x, event.altKey) * state.current.pxPerSecond -
              state.current.scrollLeft
          : null,
      );
      setHover(null);
      return;
    }
    scroller.current!.style.cursor = grab
      ? grab.part === "body"
        ? "grab"
        : "ew-resize"
      : laneAt(layout, state.current, x, y)
        ? "crosshair"
        : "";
    setHover((was) =>
      grab ? { row: grab.row, clip: grab.clip, x, y } : was ? null : was,
    );
  };

  const onPointerUp = (event: PointerEvent) => {
    const current = gesture.current;
    if (!current || current.pointer !== event.pointerId) return;
    gesture.current = null;
    setDragging(null);
    if (current.kind === "paint") {
      const drawn = stroke.current;
      if (!current.moving || !drawn) {
        stroke.current = null;
        schedule();
        return;
      }
      const row =
        latest.current.layout?.rows.find(
          (candidate) => candidate.id === current.row.id,
        ) ?? current.row;
      const { from, to } = drawn.stroke;
      const edits = paintEdits(
        row.group ?? "",
        current.angle,
        shotSpans(row.clips),
        from,
        to,
        paintMode(event),
      );
      if (edits.length === 0) {
        stroke.current = null;
        schedule();
        onStatus({ tone: "info", text: t.timeline.noShotToPaint });
        return;
      }
      drawn.stroke.mode = paintMode(event);
      send(edits, (result) => {
        if (stroke.current !== drawn) return;
        // Keep the stroke until the feed shows the result; drop it at once when refused or already shown.
        if (result && (latest.current.revision ?? -1) < result.revision)
          drawn.until = result.revision;
        else stroke.current = null;
        schedule();
      });
      return;
    }
    if (current.kind !== "clip") return;
    if (!current.moving) {
      // A click (no drag) on a clip of a multi-selection selects just it; Shift on an edge toggles it.
      if (current.toggle)
        selection.toggleClip(current.grab.clip.id, "timeline");
      else if (!event.shiftKey && !event.metaKey && !event.ctrlKey) {
        selection.selectClips([current.grab.clip.id], "timeline");
        // The preview shows the clip just picked, so inspector changes show at once (#746).
        const view = state.current;
        if (scroller.current) view.scrollLeft = scroller.current.scrollLeft;
        // The first whole frame on screen: the transport floors to a frame, which must not land left of the lanes.
        const fps = latest.current.fps;
        const visibleFrom = Math.ceil((view.scrollLeft / view.pxPerSecond) * fps - 1e-6) / fps;
        const time = selectSeek(current.grab.clip, visibleFrom, transport.get());
        if (time !== null) transport.seek(time);
      }
      return;
    }
    const edits = current.preview ? dragEdits(current.preview) : [];
    if (edits.length === 0) {
      ghost.current = null;
      schedule();
      // Sent, one member's refusal would leave the others moved: say why instead.
      if (current.preview?.blocked && current.preview.others.length > 0) {
        onStatus({
          tone: "error",
          text: t.timeline.notMoved(current.preview.others.length + 1),
        });
      }
      return;
    }
    const drawn = ghost.current;
    send(edits, (result) => {
      if (ghost.current !== drawn || !drawn) return;
      // Keep the ghost until the feed shows the result; drop it at once when refused or already shown.
      if (result && (latest.current.revision ?? -1) < result.revision)
        drawn.until = result.revision;
      else ghost.current = null;
      schedule();
    });
  };

  const onPointerCancel = () => {
    if (gesture.current) cancelDrag();
  };

  /**
   * Edit commands on right-clicked clips `ids` (the selection, or the clip alone when it was not in it), as their keys
   * run them; disabled where the key would do nothing. Ids are passed on: the menu outlives this render's selection.
   */
  const clipItems = (
    clip: ClipBox,
    ids: readonly string[],
    at: number,
  ): MenuItem[] => {
    const current = latest.current;
    const can = (kind: EditCommand) =>
      current.layout !== null &&
      commandEdits(kind, {
        layout: current.layout,
        selected: ids,
        playhead: transport.get().time,
        fps: current.fps,
      }).length > 0;
    const item = (
      label: string,
      shortcut: string,
      kind: EditCommand,
      extra: Partial<MenuItem> = {},
    ): MenuItem => ({
      label,
      shortcut,
      disabled: !can(kind),
      run: () => command(kind, ids),
      ...extra,
    });
    const file = clip.asset ?? clip.source;
    const sounding =
      current.layout?.rows.flatMap((row) =>
        row.clips.filter(
          (box) =>
            ids.includes(box.id) &&
            (box.kind === "media" || box.kind === "timeline"),
        ),
      ) ?? [];
    return [
      {
        label: t.timeline.splitHere,
        separated: true,
        disabled:
          isLocked(clip.id) || splitEdit(clip, at, current.fps).length === 0,
        run: () => splitAt(clip, at),
      },
      item(t.timeline.splitAtPlayhead, "S", { kind: "split" }),
      ...(image
        ? []
        : [
            {
              label: t.timeline.copyClips(ids.length),
              shortcut: shortcutLabel("Mod+C"),
              separated: true,
              run: () => copyFromMenu(ids),
            },
            {
              label: t.timeline.cutClips(ids.length),
              shortcut: shortcutLabel("Mod+X"),
              run: () => {
                if (copyFromMenu(ids)) cutClips(ids);
              },
            },
            {
              label: t.timeline.duplicateClips(ids.length),
              shortcut: shortcutLabel("Mod+D"),
              run: () => duplicateClips(ids),
            },
          ]),
      item(t.timeline.trimStartToPlayhead, "[", { kind: "trim", side: "head" }),
      item(t.timeline.trimEndToPlayhead, "]", { kind: "trim", side: "tail" }),
      ...(!image && sounding.length > 0
        ? [
            {
              label: clip.muted
                ? t.timeline.unmuteClips(sounding.length)
                : t.timeline.muteClips(sounding.length),
              run: () =>
                send(
                  sounding.map((box) => ({
                    op: "clip.set",
                    args: { clip: box.id, muted: !clip.muted },
                  })),
                ),
            },
          ]
        : []),
      ...(!image && clip.kind === "media" && clip.asset && !isImagePath(clip.asset)
        ? [
            ...(current.layout?.rows.some(
              (row) => row.kind === "video" && row.clips.includes(clip),
            )
              ? [
                  {
                    label: t.timeline.freezeHere,
                    separated: true,
                    disabled: isLocked(clip.id),
                    run: () => void derive(clip, at),
                  },
                  {
                    label: t.timeline.stabilizeClip,
                    disabled: isLocked(clip.id),
                    run: () => void stabilize(clip),
                  },
                ]
              : []),
            {
              label: t.timeline.reverseClip,
              disabled: isLocked(clip.id),
              run: () => void derive(clip, null),
            },
          ]
        : []),
      ...(file ? [revealItem(file, true)] : []),
      // A generated clip's composition opens in this window's editor (#746).
      ...(clip.kind === "generated" && clip.source && canOpenFiles()
        ? [
            {
              label: t.timeline.openComposition,
              run: () => void openInEditor(clip.source!),
            },
          ]
        : []),
      item(
        t.timeline.deleteClips(ids.length),
        DELETE_KEY,
        { kind: "delete", ripple: false },
        { separated: true, danger: true },
      ),
      item(
        t.timeline.rippleDeleteClips(ids.length),
        RIPPLE_DELETE_KEY,
        { kind: "delete", ripple: true },
        { danger: true },
      ),
    ];
  };

  /** Copy from a menu entry, which has no clipboard event to fill; false when there was nothing to copy. */
  const copyFromMenu = (ids: readonly string[]): boolean => {
    const text = keepClips(ids);
    if (text !== null)
      void navigator.clipboard.writeText(text).catch(() => undefined);
    return text !== null;
  };

  /** Put a text of `kind` at the playhead, selected; without the plugin that makes it, open Plugins and say so. */
  const addText = async (kind: TitleKind) => {
    onStatus({ tone: "info", text: t.timeline.textAdding });
    try {
      const at = transport.get().time;
      const added = await window.frameshell.timeline.addTitle(
        TIMELINE,
        kind,
        at,
        [...t.timeline.textStart[kind]],
      );
      if ("needs" in added) {
        showSidebarView("plugins");
        onStatus({
          tone: "error",
          text:
            added.needs === "install"
              ? t.timeline.textNeedsPlugin
              : t.timeline.textNeedsTrust,
        });
        return;
      }
      selection.selectClips([added.clip], "timeline");
      transport.seek(at + TEXT_SHOWN_S);
      onStatus({ tone: "info", text: t.timeline.textAdded });
    } catch (failure) {
      onStatus({ tone: "error", text: (failure as Error).message });
    }
  };

  const textItems = (): MenuItem[] => [
    { label: t.timeline.textHeadline, run: () => void addText("headline") },
    {
      label: t.timeline.textLowerThird,
      run: () => void addText("lower-third"),
    },
    { label: t.timeline.textWord, run: () => void addText("word") },
  ];

  /** Paste at the pointer's `time`, while there are copied clips. */
  const pasteItems = (time: number): MenuItem[] => {
    const copied = clipClipboard.get();
    if (!copied) return [];
    return [
      {
        label: t.timeline.pasteHere(copied.clips.length),
        separated: true,
        run: () => pasteClips(copied, time),
      },
    ];
  };

  /** The header's "Add subtitle track" button as a menu entry. */
  const addSubtitlesItem = (): MenuItem => ({
    label: t.timeline.addSubtitleTrack,
    disabled: !latest.current.layout?.rows.some(isClipTrack),
    run: () => addSubtitles(),
  });

  /** Mute, hide or lock a track, or turn it back: the header switches and menu. */
  const setTrack = (
    row: TrackRow,
    change: { muted: boolean } | { hidden: boolean } | { locked: boolean },
  ) => send([{ op: "track.set", args: { track: row.id, ...change } }]);

  /** Add a video or audio track on top of the stack. */
  const addTrackItems = (separated: boolean): MenuItem[] => [
    {
      label: t.timeline.addVideoTrack,
      separated,
      run: () => send([{ op: "track.add", args: { kind: "video" } }]),
    },
    {
      label: t.timeline.addAudioTrack,
      run: () => send([{ op: "track.add", args: { kind: "audio" } }]),
    },
  ];

  /**
   * A video track's "behind the person" entries (ADR 0032): one per lower video track with a media clip that it is not
   * behind already, and one to stop. Image projects have no timeline to put anything behind a person on.
   */
  const behindItems = (row: TrackRow): MenuItem[] => {
    const current = latest.current.layout;
    if (image || !current) return [];
    const set = (behind: string | null) =>
      send([{ op: "track.set", args: { track: row.id, behind } }]);
    const plates = plateChoices(current, row).filter(
      (plate) => plate.id !== row.behind,
    );
    return [
      ...plates.map(
        (plate, index): MenuItem => ({
          label: t.timeline.behindPerson(plate.label),
          separated: index === 0,
          run: () => set(plate.id),
        }),
      ),
      ...(row.behind !== null
        ? [
            {
              label: t.timeline.stopBehindPerson,
              separated: plates.length === 0,
              run: () => set(null),
            },
          ]
        : []),
    ];
  };

  /** Right-click on a track header: rename it, add subtitles of it or another track, delete it (with its clips). */
  const openTrackMenu = (event: MouseEvent, row: TrackRow) => {
    event.preventDefault();
    // Selected clips stay selected (#757): the menu acts on the track by id, and Chat about this then speaks of them.
    if (selection.get().clips.length === 0)
      selection.selectTrack(row.id, "timeline");
    // The track as the person named it; the A1 / V1 label only when it has no name (#757).
    const title = row.name ?? row.label;
    const clips = row.kind === "subtitles" ? 0 : row.clips.length;
    contextMenu.open(
      event.clientX,
      event.clientY,
      [
        ...askItems(),
        {
          label: t.timeline.renameTrack,
          separated: true,
          run: () => setRenaming(row.id),
        },
        ...(row.kind !== "subtitles" && !image
          ? [
              {
                label: row.muted
                  ? t.timeline.unmuteTrack
                  : t.timeline.muteTrack,
                run: () => setTrack(row, { muted: !row.muted }),
              },
            ]
          : []),
        ...(row.kind === "video" || row.kind === "program"
          ? [
              {
                label: row.hidden ? t.timeline.showTrack : t.timeline.hideTrack,
                run: () => setTrack(row, { hidden: !row.hidden }),
              },
            ]
          : []),
        ...(row.kind !== "subtitles" && !image
          ? [
              {
                label: trackSolo.get().has(row.id)
                  ? t.timeline.unsoloTrack
                  : t.timeline.soloTrack,
                run: () => trackSolo.toggle(row.id),
              },
            ]
          : []),
        ...(row.kind !== "subtitles"
          ? [
              {
                label: row.locked
                  ? t.timeline.unlockTrack
                  : t.timeline.lockTrack,
                run: () => setTrack(row, { locked: !row.locked }),
              },
            ]
          : []),
        ...behindItems(row),
        // On a `Music <rank>` track of `music.candidates`: hear every candidate side by side (ADR 0038).
        ...candidateItems(
          latest.current.layout?.rows ?? [],
          row,
          windowOf(event.target),
        ),
        // Once a subtitle track follows this one the menu stops offering it; the toolbar still adds a second.
        ...(unsubtitled(latest.current.layout).includes(row)
          ? [
              {
                label: t.timeline.addSubtitlesOf(title),
                run: () => addSubtitles(row.id),
              },
            ]
          : []),
        ...(image ? [] : addTrackItems(true)),
        {
          label: t.timeline.deleteTrack(title, clips),
          separated: true,
          danger: true,
          run: () =>
            send([
              {
                op: "track.remove",
                args: { track: row.id, ...(clips > 0 ? { force: true } : {}) },
              },
            ]),
        },
      ],
      windowOf(event.target),
    );
  };

  /**
   * Right-click on the ruler or the marker lane: add a marker at that time (on the frame grid), and rename or delete
   * the marker under the pointer. Image projects have no timeline to mark.
   */
  const rulerItems = (x: number, y: number): MenuItem[] => {
    const current = latest.current.layout;
    if (image || !current) return [];
    const marker = markerAt(current, state.current, x, y);
    const at = onGrid(timeAt(x));
    const left = (time: number) =>
      time * state.current.pxPerSecond - state.current.scrollLeft;
    return [
      {
        label: t.timeline.addMarker,
        separated: true,
        run: () => setNaming({ marker: null, at, x: left(at) }),
      },
      markPlayheadItem(),
      ...(marker
        ? [
            {
              label: t.timeline.renameMarker(marker.label),
              run: () =>
                setNaming({ marker, at: marker.at, x: left(marker.at) }),
            },
            {
              label: t.timeline.deleteMarker(marker.label),
              separated: true,
              danger: true,
              run: () =>
                send([{ op: "marker.remove", args: { marker: marker.id } }]),
            },
          ]
        : []),
    ];
  };

  /** The M key: name a new marker at the playhead (on the frame grid), the same input as the ruler menu's. */
  const markPlayhead = () => {
    if (image || !latest.current.layout) return;
    const view = state.current;
    const at = onGrid(transport.get().time);
    const x = at * view.pxPerSecond - view.scrollLeft;
    // Off screen: the input sits at the nearer edge, still naming the marker at the playhead.
    setNaming({
      marker: null,
      at,
      x: Math.min(Math.max(0, x), Math.max(0, view.width - 160)),
    });
  };

  const markPlayheadItem = (): MenuItem => ({
    label: t.timeline.addMarkerAtPlayhead,
    shortcut: "M",
    run: markPlayhead,
  });

  /** Save the name typed for a marker: a new one at its time, or the renamed one; an empty or unchanged name does nothing. */
  const nameMarker = (typed: string) => {
    const chosen = naming;
    setNaming(null);
    const label = typed.trim();
    if (!chosen || label === "" || label === chosen.marker?.label) return;
    send([
      chosen.marker
        ? { op: "marker.set", args: { marker: chosen.marker.id, label } }
        : { op: "marker.add", args: { at: chosen.at, label } },
    ]);
  };

  /** Save the name typed in a track header; an empty name clears it. */
  const rename = (row: TrackRow, typed: string) => {
    setRenaming(null);
    const name = typed.trim() || null;
    if (name !== row.name)
      send([{ op: "track.set", args: { track: row.id, name } }]);
  };

  /** Header of `row` while it is renamed: an input in place of its name. */
  const renameHead = (row: TrackRow) => (
    <div
      key={row.id}
      className={`track-head track-${row.kind}`}
      style={{ height: row.height }}
    >
      <span className="track-id">{row.label}</span>
      <input
        className="track-name-input"
        data-testid="track-rename-input"
        defaultValue={row.name ?? ""}
        aria-label={t.timeline.trackName(row.label)}
        autoFocus
        onFocus={(event) => event.currentTarget.select()}
        onBlur={() => setRenaming(null)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") setRenaming(null);
          else if (event.key === "Enter")
            rename(row, event.currentTarget.value);
        }}
      />
    </div>
  );

  /** Right-click: a clip not yet selected becomes the selection, then "Chat about this" and its edit commands open on it. */
  const onContextMenu = (event: MouseEvent) => {
    const box = scroller.current!;
    const rect = box.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const onLane = layout ? laneAt(layout, state.current, x, y) : null;
    if (onLane) {
      openLaneMenu(event, onLane);
      return;
    }
    if (layout && y < layout.sceneTop) {
      openAskMenu(event, rulerItems(x, y));
      return;
    }
    const edge = layout && !image ? edgeAt(layout, state.current, x, y) : null;
    const grab =
      layout && y >= layout.head ? grabAt(layout, state.current, x, y) : null;
    const scene = layout && !grab ? sceneAt(layout, state.current, x, y) : null;
    if (scene) pickScene(scene);
    else if (grab && !edge && !selected.has(grab.clip.id))
      selection.selectClips([grab.clip.id], "timeline");
    const onClip = grab && !edge ? grab.clip : null;
    const ids = onClip
      ? selected.has(onClip.id)
        ? selectedClips
        : [onClip.id]
      : [];
    const empty = !edge && !onClip && !scene && !image;
    // Beside an edge too: a short gap is all edges to the pointer.
    const gap =
      layout && !onClip && !scene && !image
        ? gapAt(layout, y + state.current.scrollTop, timeAt(x))
        : null;
    const gapItems: MenuItem[] = gap
      ? [
          {
            label: t.timeline.closeGap(formatDuration(gap.to - gap.from)),
            separated: true,
            run: () =>
              send([gapEdit(gap)], undefined, { label: "Close gap" }),
          },
        ]
      : [];
    // The menu covers what the pointer was over: its tooltip would show through beside it.
    setHover(null);
    openAskMenu(
      event,
      edge
        ? [...gapItems, ...edgeItems(edge)]
        : onClip
          ? clipItems(onClip, ids, onGrid(timeAt(x)))
          : empty
            ? [
                ...pasteItems(onGrid(timeAt(x))),
                ...gapItems,
                ...addTrackItems(true),
                addSubtitlesItem(),
                ...(image ? [] : [markPlayheadItem()]),
              ]
            : [],
    );
  };

  return (
    <>
      <TimelineTools
        image={image}
        anySelected={selectedClips.length > 0}
        blade={blade}
        onBlade={() => setBlade((on) => !on)}
        onHistory={onHistory}
        onCommand={(kind) => command(kind)}
        onDuplicate={() => duplicateClips()}
        onText={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          contextMenu.open(
            box.left,
            box.bottom,
            textItems(),
            windowOf(event.target),
          );
        }}
        snapping={snapping}
        onSnapping={() => setSnapping((on) => !on)}
        rippling={rippling}
        onRippling={() => setRippling((on) => !on)}
        canSubtitle={layout?.rows.some(isClipTrack) ?? false}
        onSubtitles={() => addSubtitles()}
        onZoomOut={() => zoom(1 / ZOOM_STEP)}
        onZoomFit={fit}
        onZoomIn={() => zoom(ZOOM_STEP)}
        onShortcuts={() => shortcutsDialog.open()}
      />
      <div className="timeline-body">
        <div className="timeline-heads">
          <div className="ruler-spacer" />
          {layout && layout.markers.length > 0 && (
            <div
              className="scene-spacer"
              style={{ height: layout.sceneTop - RULER_HEIGHT }}
              data-tip={t.timeline.markersTitle}
              data-testid="marker-lane-head"
            >
              {t.timeline.markers}
            </div>
          )}
          {layout && layout.scenes.length > 0 && (
            <div
              className="scene-spacer"
              style={{ height: layout.head - layout.sceneTop }}
              data-tip={t.timeline.scenesTitle}
            >
              {t.timeline.scenes}
            </div>
          )}
          <div
            className="timeline-heads-rows"
            // Focus on a switch out of sight makes the browser scroll this box: the lanes scroll instead, heads follow.
            onScroll={(event) => {
              const by = event.currentTarget.scrollTop;
              if (by === 0) return;
              event.currentTarget.scrollTop = 0;
              scroller.current?.scrollBy(0, by);
            }}
          >
            <div ref={heads}>
              {layout?.rows.map((row) =>
                row.kind === "program" ? (
                  <div
                    key={row.id}
                    className="program-head"
                    style={{ height: row.height + row.lanesHeight }}
                    data-lanes={row.lanes.length > 0 ? "open" : "closed"}
                  >
                    {renaming === row.id ? (
                      renameHead(row)
                    ) : (
                      <button
                        className={`track-head track-program${selectedTrack === row.id ? " is-selected" : ""}`}
                        style={{ height: row.height }}
                        data-tip={t.timeline.programHeadTitle(trackName(row))}
                        aria-pressed={selectedTrack === row.id}
                        data-track={row.id}
                        onClick={() => selection.selectTrack(row.id, "timeline")}
                        onContextMenu={(event) => openTrackMenu(event, row)}
                      >
                        <span className="track-id">{row.label}</span>
                        <span className="track-label">{row.name ?? ""}</span>
                        <TrackState
                          matte={layout ? matteBadge(layout, row, mattes) : null}
                        />
                      </button>
                    )}
                    {renaming !== row.id && (
                      <TrackToggles
                        row={row}
                        image={image}
                        onSet={(change) => setTrack(row, change)}
                        style={{
                          top: (row.height - TOGGLE_SIZE) / 2,
                          right: row.angles.length > 0 ? 30 : 6,
                        }}
                      />
                    )}
                    {row.angles.length > 0 && (
                      <button
                        className={`icon-button turn-lanes-toggle${lanesOpen.has(row.id) ? " on" : ""}`}
                        aria-pressed={lanesOpen.has(row.id)}
                        aria-label={
                          lanesOpen.has(row.id)
                            ? t.timeline.hideTurnLanes
                            : t.timeline.showTurnLanes
                        }
                        data-tip={
                          lanesOpen.has(row.id)
                            ? t.timeline.hideTurnLanes
                            : t.timeline.turnLanesTitle(trackName(row), isMac)
                        }
                        data-testid="turn-lanes-toggle"
                        data-track={row.id}
                        onClick={() => onToggleLanes(row.id)}
                      >
                        <svg viewBox="0 0 16 16" aria-hidden="true">
                          <path
                            d="M2 4.5h4M8 4.5h6M2 8h7M11 8h3M2 11.5h2M6 11.5h8"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.5"
                          />
                        </svg>
                      </button>
                    )}
                    {row.lanes.map((lane) => (
                      <div
                        key={lane.angle.id}
                        className="turn-lane-head"
                        style={
                          {
                            height: lane.height,
                            "--angle-color": `var(--angle-${lane.angle.color + 1})`,
                          } as React.CSSProperties
                        }
                        title={t.timeline.turnLaneTitle(lane.angle.name)}
                        aria-label={t.timeline.turnLaneLabel(lane.angle.name)}
                        data-testid="turn-lane-head"
                        data-angle={lane.angle.id}
                        data-turns={lane.marks.turns.length}
                      >
                        <span className="turn-lane-name">{lane.angle.name}</span>
                      </div>
                    ))}
                  </div>
                ) : renaming === row.id ? (
                  renameHead(row)
                ) : row.kind === "subtitles" ? (
                  <button
                    key={row.id}
                    className={`track-head track-subtitles${selectedTrack === row.id ? " is-selected" : ""}`}
                    style={{ height: row.height }}
                    data-tip={t.timeline.subtitleHeadTitle(trackName(row))}
                    aria-pressed={selectedTrack === row.id}
                    data-track={row.id}
                    onClick={() => selection.selectTrack(row.id, "timeline")}
                    onContextMenu={(event) => openTrackMenu(event, row)}
                  >
                    <span className="track-id">{row.label}</span>
                    <span className="track-label">
                      {row.name ?? t.timeline.wordsOf(row.followsLabel ?? "?")}
                    </span>
                  </button>
                ) : (
                  <div
                    key={row.id}
                    className={`track-head track-${row.kind}`}
                    style={{ height: row.height }}
                    data-tip={trackName(row)}
                    data-track={row.id}
                    onContextMenu={(event) => openTrackMenu(event, row)}
                  >
                    <span className="track-id">{row.label}</span>
                    <span className="track-label">{row.name ?? ""}</span>
                    <TrackState
                      matte={layout ? matteBadge(layout, row, mattes) : null}
                    />
                    <TrackToggles
                      row={row}
                      image={image}
                      onSet={(change) => setTrack(row, change)}
                    />
                  </div>
                ),
              )}
            </div>
          </div>
        </div>
        <div
          className="timeline-lanes"
          data-testid="timeline-lanes"
          data-revision={revision ?? undefined}
          data-clips={layout?.clipCount ?? 0}
          data-selected={selectedClips.join(" ")}
          data-diff={diff?.map((mark) => `${mark.change}:${mark.clip}`).join(" ")}
          data-range={range ? `${range.from}-${range.to}` : undefined}
          data-spans={
            spans.length > 0
              ? spans.map((span) => `${span.from}-${span.to}`).join(" ")
              : undefined
          }
          ref={lanesEl}
          data-playhead={transport.get().time}
          data-dragging={dragging ? dragging.preview.part : undefined}
        >
          <canvas ref={canvas} className="timeline-canvas" aria-hidden="true" />
          <div
            ref={scroller}
            className="timeline-scroller"
            tabIndex={0}
            role="region"
            aria-label={KEYS_LABEL}
            onScroll={onScroll}
            onKeyDown={onKeyDown}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            onLostPointerCapture={onPointerCancel}
            onContextMenu={onContextMenu}
            onPointerLeave={() => {
              setHover(null);
              setBladeX(null);
            }}
            onDragOver={onMediaDragOver}
            onDrop={onMediaDrop}
          >
            <div ref={sizer} className="timeline-sizer" />
          </div>
          {blade && bladeX !== null && (
            <div
              className="timeline-blade"
              style={{ left: bladeX }}
              data-testid="timeline-blade"
              aria-hidden="true"
            />
          )}
          {overlay && <div className="timeline-empty">{overlay}</div>}
          {naming && (
            <input
              className="track-name-input marker-name-input"
              data-testid="marker-name-input"
              style={{ left: Math.max(0, naming.x), top: RULER_HEIGHT - 2 }}
              defaultValue={naming.marker?.label ?? ""}
              placeholder={t.timeline.markerName}
              aria-label={t.timeline.markerName}
              maxLength={MARKER_LABEL_MAX}
              autoFocus
              onFocus={(event) => event.currentTarget.select()}
              onBlur={() => setNaming(null)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Escape") setNaming(null);
                else if (event.key === "Enter")
                  nameMarker(event.currentTarget.value);
              }}
            />
          )}
          {dragging ? (
            <DragTooltip {...dragging} fps={fps} />
          ) : (
            hover && <ClipTooltip hover={hover} fps={fps} formats={formats} />
          )}
          <ClipList
            layout={layout}
            fps={fps}
            selected={selected}
            cues={cues}
            scene={selectedScene}
          />
        </div>
      </div>
    </>
  );
}

/** History label of a call on `count` clips, as main composes its own: `Paste clip`, `Cut 3 clips`. */
function clipsLabel(verb: string, count: number): string {
  return count === 1 ? `${verb} clip` : `${verb} ${count} clips`;
}

/**
 * Whether a key pressed on `target` may edit the timeline: nothing focused, or the focus in the preview or timeline
 * panel, but not where the key means something else (typing, a list's own letters, a dialog, a menu).
 */
function reachesTimeline(target: EventTarget | null): boolean {
  const element = elementOf(target);
  if (!element || editsText(element) || element.tagName === "SELECT")
    return false;
  if (element.ownerDocument.querySelector("[aria-modal=true], [role=menu]"))
    return false;
  return (
    element.tagName === "BODY" ||
    element.closest(".panel.preview, .panel.timeline") !== null
  );
}

/** The person icon of a track `behind` a plate, with the matte's progress while it is made and a mark when it failed (ADR 0032). */
function MatteChip({ matte }: { matte: MatteBadge }) {
  const label =
    matte.state === "preparing"
      ? t.timeline.matteMaking(matte.plate, matte.progress)
      : matte.state === "failed"
        ? t.timeline.matteFailed(matte.plate, matte.error)
        : matte.state === "ready"
          ? t.timeline.matteReady(matte.plate)
          : t.timeline.behindPlate(matte.plate);
  return (
    <span
      className="track-matte"
      data-testid="track-matte"
      data-state={matte.state}
      data-plate={matte.plate}
      role="img"
      aria-label={label}
      data-tip={label}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle
          cx="8"
          cy="5.5"
          r="2.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
        />
        <path
          d="M3 14c0-3 2.3-4.8 5-4.8s5 1.8 5 4.8"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </svg>
      {matte.state === "preparing" && matte.progress !== null && (
        <span className="track-matte-text">
          {Math.round(matte.progress * 100)}%
        </span>
      )}
      {matte.state === "failed" && <span className="track-matte-text">!</span>}
    </span>
  );
}

/** Mark at the end of a track header: the matte of a track behind a person; nothing for any other track. */
function TrackState({ matte }: { matte: MatteBadge | null }) {
  if (!matte) return null;
  return (
    <span className="track-state" data-testid="track-state">
      <MatteChip matte={matte} />
    </span>
  );
}

/**
 * Switches of a track header, always shown: sound, heard alone, picture and lock, lit while in force; a click turns
 * them, the same as the header menu. All are `track.set` but heard alone, which only the preview knows. Sound on every
 * clip track (not in image projects), picture on video and program tracks, lock on every clip track.
 */
function TrackToggles({
  row,
  image,
  onSet,
  style,
}: {
  row: TrackRow;
  image: boolean;
  onSet: (
    change: { muted: boolean } | { hidden: boolean } | { locked: boolean },
  ) => void;
  style?: React.CSSProperties;
}) {
  const sound = row.kind !== "subtitles" && !image;
  const picture = row.kind === "video" || row.kind === "program";
  const alone = useTrackSolo().has(row.id);
  if (row.kind === "subtitles") return null;
  return (
    <span
      className="track-toggles"
      style={style}
      data-testid="track-toggles"
      data-muted={row.muted}
      data-hidden={row.hidden}
      data-locked={row.locked}
      data-solo={alone}
    >
      {sound && (
        <button
          type="button"
          className={`track-toggle${row.muted ? " on" : ""}`}
          aria-label={t.timeline.muteTrack}
          aria-pressed={row.muted}
          data-tip={t.timeline.muteToggle(row.muted)}
          data-testid="track-mute"
          onClick={() => onSet({ muted: !row.muted })}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M2.5 6h2.5l3.5-3v10l-3.5-3H2.5z"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
            {row.muted ? (
              <path
                d="M10.5 6l4 4M14.5 6l-4 4"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            ) : (
              <path
                d="M10.75 5.75a3.25 3.25 0 0 1 0 4.5M12.75 4a5.75 5.75 0 0 1 0 8"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            )}
          </svg>
        </button>
      )}
      {sound && (
        <button
          type="button"
          className={`track-toggle is-choice${alone ? " on" : ""}`}
          aria-label={t.timeline.soloTrack}
          aria-pressed={alone}
          data-tip={t.timeline.soloToggle(alone)}
          data-testid="track-solo"
          onClick={() => trackSolo.toggle(row.id)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M2.5 10V8a5.5 5.5 0 0 1 11 0v2M2.5 9.5h2v4h-2zM11.5 9.5h2v4h-2z"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}
      {picture && (
        <button
          type="button"
          className={`track-toggle${row.hidden ? " on" : ""}`}
          aria-label={t.timeline.hideTrack}
          aria-pressed={row.hidden}
          data-tip={t.timeline.hideToggle(row.hidden)}
          data-testid="track-hide"
          onClick={() => onSet({ hidden: !row.hidden })}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
            {row.hidden ? (
              <path
                d="M3 13L13 3"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            ) : (
              <circle
                cx="8"
                cy="8"
                r="2"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
              />
            )}
          </svg>
        </button>
      )}
      <button
        type="button"
        className={`track-toggle is-choice${row.locked ? " on" : ""}`}
        aria-label={t.timeline.lockTrack}
        aria-pressed={row.locked}
        data-tip={t.timeline.lockToggle(row.locked)}
        data-testid="track-lock"
        onClick={() => onSet({ locked: !row.locked })}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path
            d={
              row.locked
                ? "M3.5 7.5h9v6h-9zM5.5 7.5V5a2.5 2.5 0 0 1 5 0v2.5"
                : "M3.5 7.5h9v6h-9zM5.5 7.5V5a2.5 2.5 0 0 1 4.8-1"
            }
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </span>
  );
}

/** Header chip while a history entry's changes are marked on the lanes: counts by kind, and a way out. */
function DiffLegend({
  target,
  title,
  marks,
  onStop = () => selection.clear(),
}: {
  target: string;
  /** The entry in words (History's title); null while it loads: then nothing but the counts shows. */
  title: string | null;
  marks: readonly ClipDiff[] | null;
  onStop?: () => void;
}) {
  const counts = marks ? diffCounts(marks) : null;
  return (
    <span className="timeline-diff-legend" data-history={target}>
      <span
        className="panel-meta timeline-diff-title"
        title={t.timeline.changesOf(title ?? target, target)}
      >
        {title ?? ""}
      </span>
      {counts &&
        (["added", "removed", "moved", "changed"] as const)
          .filter((kind) => counts[kind] > 0)
          .map((kind) => (
            <span key={kind} className={`diff-count diff-${kind}`}>
              {t.history[kind](counts[kind])}
            </span>
          ))}
      <button
        className="icon-button"
        aria-label={t.timeline.stopShowing}
        data-tip={t.timeline.stopShowingTitle}
        onClick={onStop}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M4 4l8 8M12 4l-8 8"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          />
        </svg>
      </button>
    </span>
  );
}

/** Ghost of a drag preview, as the painter draws it. */
function toGhost(preview: DragPreview): DragGhost {
  return {
    clip: preview.clip.id,
    row: preview.row.id,
    start: preview.start,
    end: preview.end,
    blocked: preview.blocked,
    guide: preview.snapped?.time ?? null,
    others: preview.others.map((member) => ({
      clip: member.clip.id,
      row: member.row.id,
      start: member.start,
      end: member.end,
    })),
  };
}

/** Header line for an applied edit of `clips` clips: energy snapping news (ADR 0003), else what was done. */
function describe(result: OperationResult, fps: number, clips: number): Status {
  const rough = result.snaps.find((snap) => !snap.clean);
  if (rough) {
    return {
      tone: "error",
      text: t.timeline.roughSnap(
        rough.window,
        formatTimecode(rough.applied, fps),
      ),
    };
  }
  const moved = result.snaps.find(
    (snap) => Math.abs(snap.applied - snap.requested) >= 0.0005,
  );
  if (moved)
    return {
      tone: "info",
      text: t.timeline.edgeSnapped(
        formatDuration(Math.abs(moved.applied - moved.requested)),
      ),
    };
  const label = OP_LABELS[result.operation.op] ?? result.operation.op;
  return {
    tone: "info",
    text:
      clips > 1 ? t.timeline.savedMany(label, clips) : t.timeline.saved(label),
  };
}

const OP_LABELS: Record<string, string> = {
  "clip.move": t.timeline.ops.move,
  "clip.trim": t.timeline.ops.trim,
  "clip.split": t.timeline.ops.split,
  "clip.copy": t.timeline.ops.copy,
  "clip.remove": t.timeline.ops.remove,
  "clip.set": t.timeline.ops.clipSet,
  cut: t.timeline.ops.cut,
  revert: t.timeline.ops.revert,
  "track.add": t.timeline.ops.trackAdd,
  "track.set": t.timeline.ops.trackSet,
  "multicam.paint": t.timeline.ops.paint,
  "marker.add": t.timeline.ops.markerAdd,
  "marker.set": t.timeline.ops.markerSet,
  "marker.remove": t.timeline.ops.markerRemove,
};

/**
 * Track a new subtitle track should follow: the selected clip's track, else
 * the first whose clips have a transcript, else the base video (then audio)
 * track; tracks without subtitles first, so the toolbar adds a second track of
 * the same words only once every clip track has one. Null when there is no
 * clip track.
 */
function subtitleSource(
  layout: TimelineLayout | null,
  selectedClips: readonly string[],
  subtitles: SubtitlesState,
): string | null {
  const open = unsubtitled(layout);
  const rows =
    open.length > 0 ? open : (layout?.rows.filter(isClipTrack) ?? []);
  const picked = rows.find((row) =>
    row.clips.some((clip) => selectedClips.includes(clip.id)),
  );
  const transcribed = rows.find((row) =>
    row.clips.some(
      (clip) =>
        clip.asset !== null && subtitles.transcriptOf(clip.asset) !== null,
    ),
  );
  // Rows list the top video layer first: the base track is the last video row.
  const base = rows.filter((row) => row.kind === "video").at(-1) ?? rows[0];
  return (picked ?? transcribed ?? base)?.id ?? null;
}

/** Video, audio and program tracks: the ones subtitles follow (a program track since ADR 0052). */
function isClipTrack(row: TrackRow): boolean {
  return row.kind === "video" || row.kind === "audio" || row.kind === "program";
}

/** Clip tracks that no subtitle track follows yet, in row order. */
function unsubtitled(layout: TimelineLayout | null): TrackRow[] {
  const rows = layout?.rows ?? [];
  const followed = new Set(
    rows.flatMap((row) =>
      row.kind === "subtitles" && row.follows ? [row.follows] : [],
    ),
  );
  return rows.filter((row) => isClipTrack(row) && !followed.has(row.id));
}

/** Why a key did nothing, in the header. */
function nothingToDo(command: EditCommand, anySelected: boolean): string {
  switch (command.kind) {
    case "split":
    case "trim":
      return anySelected
        ? t.timeline.noSelectedUnderPlayhead
        : t.timeline.noClipUnderPlayhead;
    case "nudge":
    case "delete":
      return anySelected
        ? t.timeline.nothingToChange
        : t.timeline.selectClipFirst;
  }
}

function ClipTooltip({
  hover,
  fps,
  formats,
}: {
  hover: { row: TrackRow; clip: ClipBox; x: number; y: number };
  fps: number;
  formats: ReadonlySet<string>;
}) {
  const { row, clip } = hover;
  const adjusted = markedFormats(clip, formats);
  return (
    <div
      className="clip-tooltip"
      style={{ left: hover.x + 12, top: hover.y + 14 }}
      role="tooltip"
    >
      <strong>{clip.name}</strong>
      <span>
        {t.timeline.range(
          formatTimecode(clip.start, fps),
          formatTimecode(clip.end, fps),
        )}
      </span>
      <span className="clip-tooltip-faint">
        {clip.problem
          ? clip.problem
          : t.timeline.clipDetail(
              formatDuration(clip.end - clip.start),
              row.label,
              clipKindName(clip),
            )}
      </span>
      {clip.renderError && (
        <span className="clip-tooltip-danger" data-testid="clip-tooltip-render">
          {clip.renderError}
        </span>
      )}
      {adjusted.length > 0 && (
        <span data-testid="clip-tooltip-formats">
          {t.timeline.formatOverrides(adjusted.join(", "))}
        </span>
      )}
    </div>
  );
}

/** What a clip is, for its tooltip: nothing for media (the name is its file), the plugin type of a generated clip. */
function clipKindName(clip: ClipBox): string | null {
  if (clip.kind === "media") return null;
  if (clip.kind === "generated")
    return t.timeline.clipKinds.generated(clip.type);
  return t.timeline.clipKinds[clip.kind];
}

/** A track as people see it in tooltips: its label and name (`V1 · Interview`), never its id. */
function trackName(row: TrackRow): string {
  return row.name ? `${row.label} · ${row.name}` : row.label;
}

/** Where the dragged clip or edge would land, next to the pointer. */
function DragTooltip({
  preview,
  x,
  y,
  fps,
}: {
  preview: DragPreview;
  x: number;
  y: number;
  fps: number;
}) {
  const { part, clip, row } = preview;
  const moved =
    preview.others.length > 0
      ? t.timeline.clipsCount(preview.others.length + 1)
      : clip.name;
  const title =
    part === "body"
      ? t.timeline.moveTitle(moved)
      : (part === "head" ? t.timeline.trimStart : t.timeline.trimEnd)(
          preview.ripple,
          clip.name,
        );
  // A ripple head trim keeps the clip's left edge: its source in moves instead.
  const shift =
    part === "head" && preview.ripple
      ? (preview.edge - clip.start) * clip.speed
      : null;
  const time = part === "tail" ? preview.end : preview.start;
  return (
    <div
      className="clip-tooltip drag-tooltip"
      style={{ left: x + 12, top: y + 14 }}
      role="tooltip"
    >
      <strong>{title}</strong>
      <span>
        {shift !== null
          ? t.timeline.sourceIn(
              shift < 0 ? "-" : "+",
              formatDuration(Math.abs(shift)),
            )
          : formatTimecode(time, fps)}
        {part === "body" && row.id !== preview.from.id
          ? t.timeline.onTrack(row.label)
          : ""}
      </span>
      <span
        className={
          preview.blocked ? "clip-tooltip-danger" : "clip-tooltip-faint"
        }
      >
        {preview.blocked
          ? t.timeline.overlapRefused
          : preview.snapped
            ? snappedText(preview.snapped)
            : formatDuration(preview.end - preview.start)}
      </span>
    </div>
  );
}

/** What the drag tooltip says about the target an edge landed on. */
function snappedText(point: SnapPoint): string {
  if (point.kind === "marker") return t.timeline.snappedMarker(point.label);
  if (point.kind === "beat") return t.timeline.snappedBeat;
  if (point.kind === "bar") return t.timeline.snappedBar;
  return point.kind === "playhead"
    ? t.timeline.snappedPlayhead
    : t.timeline.snappedEdge;
}

/** The canvas is opaque to assistive tech: the same markers, clips and subtitle cues as a list, selection included, for screen readers and tests. */
function ClipList({
  layout,
  fps,
  selected,
  cues,
  scene,
}: {
  layout: TimelineLayout | null;
  fps: number;
  selected: ReadonlySet<string>;
  cues: ReadonlyMap<string, readonly CueBox[]>;
  scene: SelectedScene | null;
}) {
  if (!layout) return null;
  return (
    <ul className="sr-only" aria-label={t.timeline.clipListLabel}>
      {layout.grid && (
        <li
          data-grid={layout.grid.low ? "low" : "on"}
          data-beats={layout.grid.beats.length}
          data-bars={layout.grid.bars.length}
          data-bpm={layout.grid.bpm}
        >
          {t.timeline.gridItem(
            layout.grid.bpm,
            layout.grid.meter,
            layout.grid.low,
          )}
        </li>
      )}
      {layout.markers.map((marker) => (
        <li key={marker.id} data-marker={marker.id} data-at={marker.at}>
          {t.timeline.markerItem(marker.label, formatTimecode(marker.at, fps))}
        </li>
      ))}
      {layout.scenes.map((box) => {
        const chosen = scene?.script === box.script && scene.slug === box.slug;
        return (
          <li
            key={`${box.script}#${box.slug}`}
            data-scene={`${box.script}#${box.slug}`}
            data-filled={box.clips.length > 0}
            data-source={box.source}
            data-selected={chosen || undefined}
          >
            {t.timeline.sceneItem(
              box.title,
              formatTimecode(box.start, fps),
              formatTimecode(box.end, fps),
              box.clips.length,
              chosen,
              box.source === "planned",
            )}
          </li>
        );
      })}
      {layout.rows.flatMap((row) =>
        row.kind === "subtitles"
          ? (cues.get(row.id) ?? []).map((cue) => (
              <li key={`${row.id}@${cue.start}`} data-cue={row.id}>
                {`${row.label}: "${cue.text}", ${formatTimecode(cue.start, fps)} to ${formatTimecode(cue.end, fps)}`}
              </li>
            ))
          : row.clips.map((clip) => (
              <li
                key={clip.id}
                data-clip={clip.id}
                data-selected={selected.has(clip.id) || undefined}
              >
                {`${row.label}: ${clip.name}, ${formatTimecode(clip.start, fps)} to ${formatTimecode(clip.end, fps)}`}
                {clip.problem ? `, ${clip.problem}` : ""}
                {clipBadges(clip)
                  .map((badge) => `, ${badge}`)
                  .join("")}
                {selected.has(clip.id) ? `, ${t.timeline.selected}` : ""}
              </li>
            )),
      )}
    </ul>
  );
}
