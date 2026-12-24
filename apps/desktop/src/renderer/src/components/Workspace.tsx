import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import type { ProjectSetup, ProjectView } from "../../../shared/api.js";
import {
  type DetachablePanel,
  type Layout,
  type PanelId,
  type SidebarView,
  resizePanel,
  setCenterSplit,
  togglePanel,
} from "../../../shared/layout.js";
import { askAgent, composeReference } from "../ask/ask-agent.js";
import { useConnectedAgentTargets } from "../ask/connected-targets.js";
import { connectPanel } from "../connect/store.js";
import { agentTargets } from "../ask/agent-targets.js";
import { chatTargets, targetName } from "../ask/chat-targets.js";
import { importNotice, useFileDrop } from "../file-drop.js";
import { isImagePath } from "../../../shared/image-files.js";
import { imageFromFrame, isFrameImageKey } from "../frame-image.js";
import { rich, t } from "../i18n.js";
import { systemErrorText } from "../system-error.js";
import { handoffKindOf, handoffNotice } from "../handoff-notice.js";
import { videoExport } from "../export/store.js";
import { usePanelWindow } from "../panel-window.js";
import { transport } from "../preview/transport.js";
import { useProjectKind } from "../preview/useProgram.js";
import { PANEL_KEYS, isMac, panelShortcut } from "../shortcuts.js";
import { cutToAngle } from "../timeline/angle-cut.js";
import { angleKey } from "../timeline/angle-keys.js";
import { SELECTION_TIMELINE, selection } from "../selection.js";
import { DockedElsewhere } from "./DetachControls.js";
import { type UiHost, uiLink, useUiLink } from "../ui-link.js";
import { registerEditorOpener } from "../editor-opener.js";
import { EditorArea } from "./EditorArea.js";
import { LayersPanel } from "./LayersPanel.js";
import { PreviewPanel } from "./PreviewPanel.js";
import { ProposalBar } from "./ProposalBar.js";
import { turnedOff } from "../review/model.js";
import { reviewState, setReviewEnabled, startReview, watchReview } from "../review/store.js";
import { PanelWindow } from "./PanelWindow.js";
import { onSidebarView } from "../sidebar-request.js";
import { Sidebar, SidebarWindow, sidebarViews } from "./Sidebar.js";
import { Splitter } from "./Splitter.js";
import { teleprompter } from "../teleprompter/store.js";
import { StatusBar } from "./StatusBar.js";
import { ConnectAiButton } from "./ConnectAi.js";
import { type AgentTerminal, TerminalPanel } from "./TerminalPanel.js";
import { TerminalMark } from "./TerminalMark.js";
import { shortcutsDialog } from "./ShortcutsDialog.js";
import { TimelinePanel } from "./TimelinePanel.js";
import { TRANSCRIPT_TAB, type TranscriptFocus } from "./TranscriptView.js";
import { isTranscriptPath } from "../transcript/useTranscripts.js";
import { elementOf, listenEverywhere, windowOf } from "../windows.js";

const SAVE_DELAY_MS = 300;
/** How long a "Chat about this" notice stays in the status bar, ms. */
const NOTICE_MS = 5000;

/** Panels of the project window, as `data-panel` names them: what Cmd/Ctrl+Shift+Enter maximizes. */
type WorkspacePanel = "sidebar" | "preview" | "editor" | "timeline" | "terminal";

/** Keyboard toggles; Mod = Cmd on macOS, Ctrl elsewhere. */
const SHORTCUTS: Record<string, PanelId> = Object.fromEntries(Object.entries(PANEL_KEYS).map(([panel, key]) => [key, panel as PanelId]));

/**
 * Project window: SPEC §10 layout with resizable, collapsible, per-project
 * persisted panels. Any panel can move to its own window (ADR 0012): the
 * preview, the timeline, the editor, each sidebar view and each terminal tab.
 * The slot left says so and brings the panel back. Which panels are detached
 * is global and kept by main, so the project opens with them where they
 * were. Cmd/Ctrl+Shift+Enter maximizes the focused panel in place.
 */
export function Workspace({ project }: { project: ProjectView }) {
  const [layout, setLayout] = useState<Layout | null>(null);
  const [tabs, setTabs] = useState<string[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<string | null>(null);
  const [transcriptFocus, setTranscriptFocus] = useState<TranscriptFocus | null>(null);
  // A file-system failure in words stays until dismissed (#748); any other notice clears after NOTICE_MS.
  // An export's notice stays too, with what the file leaves out and a way to its folder (#749).
  const [notice, setNoticeState] = useState<{ text: string; sticky: boolean; details?: readonly string[]; reveal?: string } | null>(null);
  const setNotice = useCallback((text: string | null) => setNoticeState(text === null ? null : { text, sticky: false }), []);
  const showError = useCallback((error: Error) => {
    const said = systemErrorText(error.message);
    setNoticeState({ text: said ?? error.message, sticky: said !== null });
  }, []);
  const setup = useProjectSetup();
  const connectedAgents = useConnectedAgentTargets();
  // An image project (ADR 0017) shows its layers where the timeline goes.
  const image = useProjectKind() === "image";
  const dragBase = useRef<Layout | null>(null);
  const centerRow = useRef<HTMLDivElement>(null);
  const terminals = useRef<AgentTerminal>(null);
  const [detached, setDetached] = useState<ReadonlySet<DetachablePanel>>(new Set());
  const setPanelDetached = useCallback(
    (panel: DetachablePanel, out: boolean) =>
      setDetached((current) => {
        if (current.has(panel) === out) return current;
        const next = new Set(current);
        if (out) next.add(panel);
        else next.delete(panel);
        return next;
      }),
    [],
  );
  const previewWindow = usePanelWindow(detached.has("preview") ? "preview" : null, t.workspace.windowTitle(t.workspace.preview, project.name), () =>
    setPanelDetached("preview", false),
  );
  const editorWindow = usePanelWindow(detached.has("editor") ? "editor" : null, t.workspace.windowTitle(t.workspace.editor, project.name), () =>
    setPanelDetached("editor", false),
  );
  const detachedViews = useMemo(
    () => new Set(sidebarViews(image).map(({ id }) => id).filter((view) => detached.has(view))) as ReadonlySet<SidebarView>,
    [detached, image],
  );
  const [maximized, setMaximized] = useState<WorkspacePanel | null>(null);

  // Cmd/Ctrl+Shift+Enter: the panel holding the focus, else the one last clicked, fills the window; again restores.
  // A detached panel's window holds that panel alone: there the key does nothing.
  useEffect(() => {
    let last: WorkspacePanel | null = null;
    const onPointer = (event: PointerEvent) => (last = panelAt(event.target) ?? last);
    const onKey = (event: KeyboardEvent) => {
      if (!(isMac ? event.metaKey : event.ctrlKey) || !event.shiftKey || event.altKey || event.key !== "Enter") return;
      event.preventDefault();
      event.stopPropagation();
      if (windowOf(event.target) !== window) return;
      const panel = panelAt(event.target) ?? last;
      setMaximized((current) => (current ? null : panel));
    };
    window.addEventListener("pointerdown", onPointer, true);
    const offKeys = listenEverywhere("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      offKeys();
    };
  }, []);

  // A maximized panel that leaves its slot (detached, collapsed) gives the window back to the others.
  useEffect(() => {
    if (!maximized || !layout) return;
    const collapsed = maximized in layout.panels && layout.panels[maximized as PanelId].collapsed;
    const gone = (maximized === "preview" || maximized === "editor" || maximized === "timeline") && detached.has(maximized);
    if (collapsed || gone) setMaximized(null);
  }, [maximized, layout, detached]);

  useEffect(() => {
    void window.frameshell.panels.detached().then((panels) => setDetached(new Set(panels)));
  }, [project.dir]);

  // The Shoot view's "Open teleprompter": the teleprompter goes to its own window, for a second screen or a prompter.
  useEffect(() => teleprompter.onOpen(() => setPanelDetached("teleprompter", true)), [setPanelDetached]);

  useEffect(() => {
    void window.frameshell.layout.load().then(setLayout);
  }, [project.dir]);

  // Clip ids, times and the teleprompter's place belong to one project: another project starts with nothing selected, at 0,
  // and so does leaving this one.
  useEffect(() => {
    selection.clear();
    transport.seek(0);
    teleprompter.setScript(null);
    return () => {
      selection.clear();
      transport.seek(0);
      teleprompter.setScript(null);
    };
  }, [project.dir]);

  // Persist after the user stops changing things.
  useEffect(() => {
    if (!layout) return;
    const timer = setTimeout(() => window.frameshell.layout.save(layout), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [layout]);

  const toggle = useCallback((id: PanelId) => setLayout((current) => current && togglePanel(current, id)), []);
  /** Whatever needs a terminal (Chat about this, a film idea) opens the panel; a no-op while it is open. */
  const revealTerminal = useCallback(
    () => setLayout((current) => (current?.panels.terminal.collapsed ? togglePanel(current, "terminal") : current)),
    [],
  );

  useEffect(() => {
    if (!notice || notice.sticky) return;
    const timer = setTimeout(() => setNoticeState(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  // Keys 1-9 cut to that angle at the playhead, also while playing; Shift adds it to the shot.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = angleKey(event);
      if (!key) return;
      void cutToAngle(key.number, key.additive).then(
        (outcome) => {
          if (outcome.kind === "no-shot") setNotice(t.workspace.angleNoShot);
          else if (outcome.kind === "no-angle") setNotice(t.workspace.angleNoAngle(outcome.number, outcome.count));
        },
        showError,
      );
    };
    return listenEverywhere("keydown", onKey);
  }, []);

  // Media dropped from the OS goes into assets/; in an image project each picture also becomes a layer on top.
  // The terminal keeps drops for itself.
  const dropping = useFileDrop(
    useCallback(
      (paths: string[]) => {
        void window.frameshell.media
          .import(paths)
          .then(async ({ imported, refused }) => {
            // An image project stacks pictures only: say which imports are no layer (#751).
            setNotice(importNotice(imported, refused, image ? imported.filter((path) => !isImagePath(path)) : []));
            if (image && imported.length > 0) await window.frameshell.timeline.addLayers(SELECTION_TIMELINE, imported);
          })
          .catch(showError);
      },
      [image],
    ),
    { ignore: ".terminal-view" },
  );

  /** The terminal panel is on screen, docked open or in its own window: someone is using a terminal. */
  const terminalShown = useRef(false);
  terminalShown.current = (layout !== null && !layout.panels.terminal.collapsed) || detached.has("terminal");

  // "Chat about this" (SPEC decision 21, ADR 0025): the selection's reference goes to an agent wherever it runs. In an app
  // terminal it is typed at the prompt, unsent (ADR 0012); an agent outside the app gets it in its inbox. With no
  // agent anywhere it goes to the clipboard, never to a bare shell (ADR 0048). With the terminal on screen the status bar
  // says to start one there; with it folded (#791) Connect your AI opens, so someone who does not code is never left in a shell.
  // "Copy reference" puts the same lines on the clipboard.
  useEffect(() => agentTargets.start(), [project.dir]);
  useEffect(() => {
    let asking = false;
    return askAgent.install({
      targets: () =>
        chatTargets(terminals.current?.agents() ?? [], agentTargets.get().targets, (name) => t.workspace.askExternalTarget(name, project.name)),
      send: (extra, target) => {
        if (asking) return;
        asking = true;
        void composeReference()
          .then(async ({ lines: reference, warning }) => {
            const lines = [...reference, ...extra];
            if (lines.length === 0) {
              setNotice(t.workspace.askNothing);
              return;
            }
            setNotice(warning);
            if (target?.kind === "external") {
              const external = agentTargets.get().targets.find((each) => each.id === target.target);
              const name = external ? targetName(external) : target.target;
              try {
                const { read } = await window.frameshell.agents.send(target.target, lines);
                agentTargets.sent(target.target, name, read);
              } catch (error) {
                setNotice(t.workspace.askNotSent(name, (error as Error).message));
              }
              return;
            }
            const panel = terminals.current;
            // Only an agent's terminal gets it typed (ADR 0048): at a bare shell prompt Enter would run it as a command.
            if (panel && (target?.kind === "terminal" || panel.agents().length > 0)) {
              if (target?.kind !== "terminal" || !panel.typeInto(target.key, lines, revealTerminal)) panel.type(lines, revealTerminal);
              return;
            }
            await navigator.clipboard.writeText(`${lines.join("\n")}\n`);
            if (!terminalShown.current) {
              setNotice(warning ?? t.workspace.askConnect);
              connectPanel.open(window, project.name);
              return;
            }
            if (panel) {
              // The terminal shows the agent guide, where one starts.
              revealTerminal();
              setNotice(t.workspace.askCopiedNoAgent);
            } else setNotice(t.workspace.askCopied);
          })
          .catch(showError)
          .finally(() => (asking = false));
      },
      copy: () => {
        if (asking) return;
        asking = true;
        void composeReference()
          .then(async ({ lines, warning }) => {
            if (lines.length === 0) {
              setNotice(t.workspace.askNothing);
              return;
            }
            await navigator.clipboard.writeText(lines.join("\n"));
            setNotice(warning ?? t.workspace.referenceCopied);
          })
          .catch(showError)
          .finally(() => (asking = false));
      },
    });
  }, [revealTerminal, project.name]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(isMac ? event.metaKey : event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() === "l" && askKeyApplies(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        askAgent.run();
        return;
      }
      const panel = SHORTCUTS[event.key.toLowerCase()];
      if (!panel) return;
      event.preventDefault();
      event.stopPropagation();
      toggle(panel);
    };
    return listenEverywhere("keydown", onKey, true);
  }, [toggle]);

  const openFile = useCallback((path: string) => {
    setTabs((current) => (current.includes(path) ? current : [...current, path]));
    setActive(path);
  }, []);

  // The explorer opens transcript files in the transcript view; its "Open JSON" opens the file itself.
  // An image project has no transcript view (ADR 0017): there they open as JSON.
  const browseFile = useCallback(
    (path: string) => {
      if (image || !isTranscriptPath(path)) return openFile(path);
      openFile(TRANSCRIPT_TAB);
      setTranscriptFocus({ path });
    },
    [openFile, image],
  );

  // Review mode (ADR 0019): follow the proposal; File > Review agent changes before applying flips the switch.
  useEffect(() => {
    const stop = startReview();
    // Turning review mode off, by the switch, the menu or a stray click, says so: agent changes now land at once (#824).
    let last = reviewState();
    const offReview = watchReview(() => {
      const next = reviewState();
      if (turnedOff(last, next)) setNotice(t.review.turnedOff);
      last = next;
    });
    const offMenu = window.frameshell.menu.onCommand((command) => {
      if (command === "toggleTerminal") toggle("terminal");
      if (command === "showShortcuts") shortcutsDialog.open();
      if (command === "toggleReview") void setReviewEnabled(!reviewState().enabled);
    });
    return () => {
      stop();
      offReview();
      offMenu();
    };
  }, []);

  // The transcript view from anywhere: Mod+Shift+T, View > Transcript, the timeline header, the tab strip.
  const showTranscript = useCallback(() => openFile(TRANSCRIPT_TAB), [openFile]);
  useEffect(() => {
    if (image) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(isMac ? event.metaKey : event.ctrlKey) || event.altKey || !event.shiftKey || event.key.toLowerCase() !== "t") return;
      event.preventDefault();
      event.stopPropagation();
      showTranscript();
    };
    const offKeys = listenEverywhere("keydown", onKey, true);
    const offMenu = window.frameshell.menu.onCommand((command) => {
      if (command === "showTranscript") showTranscript();
    });
    return () => {
      offKeys();
      offMenu();
    };
  }, [showTranscript, image]);

  // View > Shoot and View > Teleprompter (#737): the sidebar opens on that view, also when it was hidden.
  useEffect(() => {
    if (image) return;
    return window.frameshell.menu.onCommand((command) => {
      if (command !== "showShoot" && command !== "showTeleprompter") return;
      const sidebarView = command === "showShoot" ? "shoot" : "teleprompter";
      setLayout((current) => {
        if (!current) return current;
        const shown = current.panels.sidebar.collapsed ? togglePanel(current, "sidebar") : current;
        return { ...shown, sidebarView };
      });
    });
  }, [image]);

  // New image from the frame at the playhead (ADR 0017): Mod+Shift+S or File > New Image from Frame; a video project's only.
  useEffect(() => {
    if (image) return;
    const run = () =>
      void imageFromFrame().then(
        (dir) => dir && setNotice(t.workspace.frameImageOpened(dir.split(/[\\/]/).pop() ?? dir)),
        showError,
      );
    const offKeys = listenEverywhere(
      "keydown",
      (event) => {
        if (!isFrameImageKey(event, isMac)) return;
        event.preventDefault();
        event.stopPropagation();
        run();
      },
      true,
    );
    const offMenu = window.frameshell.menu.onCommand((command) => {
      if (command === "imageFromFrame") run();
    });
    return () => {
      offKeys();
      offMenu();
    };
  }, [image]);

  // File > Export OpenTimelineIO / Export Premiere XML (ADR 0045, 0047): main asks where, the daemon writes the file; a video project's only.
  useEffect(() => {
    if (image) return;
    let running = false;
    return window.frameshell.menu.onCommand((command) => {
      // File > Export video… (#738): the same export as the preview's button, which shows its progress.
      if (command === "exportVideo") return void videoExport.start();
      const kind = handoffKindOf(command);
      if (kind === undefined || running) return;
      running = true;
      window.frameshell.timeline
        .exportHandoff(kind, SELECTION_TIMELINE)
        .then(
          (result) => result && setNoticeState({ text: handoffNotice(result, kind, t.workspace), sticky: true, details: result.warnings, reveal: result.path }),
          showError,
        )
        .finally(() => {
          running = false;
        });
    });
  }, [image]);

  // Panels open project files in this window's editor through one opener (#746: a generated clip's composition).
  useEffect(() => {
    registerEditorOpener(browseFile);
    return () => registerEditorOpener(null);
  }, [browseFile]);

  // What the agent sees of this window (`ui_state`) and how it navigates it. Commands commit synchronously,
  // so the state the agent gets back already shows the opened tab or panel.
  const editorState = useRef({ active, tabs });
  editorState.current = { active, tabs };
  useEffect(() => uiLink.changed(), [active, tabs]);
  // A dialog asked for a sidebar view (the voiceover dialog's "Open Plugins").
  useEffect(
    () =>
      onSidebarView((view) =>
        setLayout((current) => {
          if (!current) return current;
          const shown = current.panels.sidebar.collapsed ? togglePanel(current, "sidebar") : current;
          return { ...shown, sidebarView: view };
        }),
      ),
    [],
  );
  const host = useMemo<UiHost>(
    () => ({
      editor: () => editorState.current,
      openFile: (path) => flushSync(() => browseFile(path)),
      showHistory: () =>
        flushSync(() =>
          setLayout((current) => {
            if (!current) return current;
            const shown = current.panels.sidebar.collapsed ? togglePanel(current, "sidebar") : current;
            return { ...shown, sidebarView: "history" };
          }),
        ),
    }),
    [browseFile],
  );
  useUiLink(host);

  const closeFile = useCallback((path: string) => {
    setTabs((current) => {
      const index = current.indexOf(path);
      const next = current.filter((tab) => tab !== path);
      setActive((was) => (was === path ? (next[Math.min(index, next.length - 1)] ?? null) : was));
      return next;
    });
  }, []);

  // A project that becomes an image project (`kind` edited) closes its transcript tab.
  useEffect(() => {
    if (image) closeFile(TRANSCRIPT_TAB);
  }, [image, closeFile]);

  if (!layout) return <div className="boot" />;
  const { sidebar, terminal, timeline } = layout.panels;
  const bottomTitle = image ? t.workspace.layers : t.workspace.timeline;

  /** Drag handlers for a panel edge; `sign` maps pointer offset onto panel growth. */
  const edge = (id: PanelId, sign: 1 | -1) => ({
    onDragStart: () => (dragBase.current = layout),
    onDrag: (offset: number) => {
      const base = dragBase.current;
      if (base) setLayout(resizePanel(base, id, base.panels[id].size + sign * offset));
    },
    onDragEnd: () => (dragBase.current = null),
  });

  // With nothing open the docked editor gives its room to the preview and the clip settings beside it.
  const editorIdle = tabs.length === 0 && !detached.has("editor") && maximized !== "editor";

  /** `data-panel` and the maximized class of a panel's slot. */
  const slot = (panel: WorkspacePanel) => ({
    "data-panel": panel,
    className: `panel ${panel}${panel === "terminal" ? "-panel" : ""}${maximized === panel ? " is-maximized" : ""}`,
  });

  return (
    <div className={`workspace${maximized ? " is-maximized" : ""}`} data-maximized={maximized ?? undefined}>
      <header className="titlebar drag">
        <span className="titlebar-project">{project.name}</span>
        <span className="titlebar-path">{project.dir}</span>
        <div className="titlebar-actions">
          <ConnectAiButton className="button titlebar-connect" project={project.name} />
        </div>
      </header>
      {project.synced && <SyncWarning synced={project.synced} />}
      <ProposalBar idle />

      <div className="main-row">
        {sidebar.collapsed ? (
          <CollapsedRail side="left" label={t.workspace.showSidebar} shortcut={panelShortcut("sidebar")} onExpand={() => toggle("sidebar")} />
        ) : (
          <>
            <div {...slot("sidebar")} style={{ flexBasis: sidebar.size }}>
              <Sidebar
                image={image}
                view={layout.sidebarView}
                onView={(view) => setLayout({ ...layout, sidebarView: view })}
                onCollapse={() => toggle("sidebar")}
                onOpenFile={browseFile}
                activeFile={active}
                mediaUrl={project.mediaUrl}
                detached={detachedViews}
                onDetach={setPanelDetached}
              />
            </div>
            <Splitter orientation="vertical" label={t.workspace.resizeSidebar} {...edge("sidebar", 1)} />
          </>
        )}

        <div className="center-column">
          <div className="center-row" ref={centerRow}>
            <div {...slot("preview")} style={{ flexBasis: editorIdle ? "100%" : `${layout.centerSplit * 100}%` }}>
              {detached.has("preview") ? (
                <DockedElsewhere title={t.workspace.preview} onBringBack={() => setPanelDetached("preview", false)} />
              ) : (
                <PreviewPanel project={project} detached={false} onDetach={() => setPanelDetached("preview", true)} />
              )}
            </div>
            {previewWindow &&
              createPortal(
                <div className="panel preview">
                  <ProposalBar />
                  <PreviewPanel project={project} detached onDetach={() => setPanelDetached("preview", false)} />
                </div>,
                previewWindow,
              )}
            {!editorIdle && (
              <Splitter
                orientation="vertical"
                label={t.workspace.resizePreviewEditor}
                onDragStart={() => (dragBase.current = layout)}
                onDrag={(offset) => {
                  const base = dragBase.current;
                  const width = centerRow.current?.clientWidth ?? 1;
                  if (base) setLayout(setCenterSplit(base, base.centerSplit + offset / width));
                }}
                onDragEnd={() => (dragBase.current = null)}
              />
            )}
            {/* Hidden, not unmounted: the editor keeps its models. */}
            <div {...slot("editor")} style={editorIdle ? { display: "none" } : undefined}>
              <EditorArea
                tabs={tabs}
                active={active}
                onActivate={setActive}
                onClose={closeFile}
                onOpenFile={openFile}
                transcriptFocus={transcriptFocus}
                transcript={!image}
                detached={detached.has("editor")}
                target={editorWindow}
                onDetach={(out) => setPanelDetached("editor", out)}
                mediaUrl={project.mediaUrl}
              />
            </div>
          </div>
          {detached.has("timeline") ? (
            <div className="panel timeline">
              <DockedElsewhere compact title={bottomTitle} onBringBack={() => setPanelDetached("timeline", false)} />
            </div>
          ) : (
            <>
              {!timeline.collapsed && (
                <Splitter orientation="horizontal" label={image ? t.workspace.resizeLayers : t.workspace.resizeTimeline} {...edge("timeline", -1)} />
              )}
              <div {...slot("timeline")} style={{ height: timeline.collapsed ? undefined : timeline.size }}>
                {image ? (
                  <LayersPanel
                    mediaUrl={project.mediaUrl}
                    collapsed={timeline.collapsed}
                    onToggle={() => toggle("timeline")}
                    onDetach={() => setPanelDetached("timeline", true)}
                  />
                ) : (
                  <TimelinePanel
                    collapsed={timeline.collapsed}
                    onToggle={() => toggle("timeline")}
                    onShowTranscript={showTranscript}
                    onDetach={() => setPanelDetached("timeline", true)}
                    onOpenFile={browseFile}
                  />
                )}
              </div>
            </>
          )}
          {detached.has("timeline") && (
            <PanelWindow panel="timeline" title={t.workspace.windowTitle(bottomTitle, project.name)} onClosed={() => setPanelDetached("timeline", false)}>
              <div className="panel timeline">
                <ProposalBar />
                {image ? (
                  <LayersPanel mediaUrl={project.mediaUrl} collapsed={false} detached onDetach={() => setPanelDetached("timeline", false)} />
                ) : (
                  <TimelinePanel collapsed={false} onShowTranscript={showTranscript} detached onDetach={() => setPanelDetached("timeline", false)} onOpenFile={browseFile} />
                )}
              </div>
            </PanelWindow>
          )}
        </div>

        {/* Terminals stay mounted while collapsed: shells and agents keep running. */}
        {!terminal.collapsed && <Splitter orientation="vertical" label={t.workspace.resizeTerminal} {...edge("terminal", -1)} />}
        {terminal.collapsed && (
          <CollapsedRail
            side="right"
            label={t.workspace.showTerminal}
            shortcut={panelShortcut("terminal")}
            onExpand={() => toggle("terminal")}
            mark={<TerminalMark />}
            text={t.terminal.terminal}
          />
        )}
        <div {...slot("terminal")} style={terminal.collapsed ? { display: "none" } : { flexBasis: terminal.size }}>
          <TerminalPanel
            ref={terminals}
            projectName={project.name}
            projectDir={project.dir}
            visible={!terminal.collapsed}
            onCollapse={() => toggle("terminal")}
            onReveal={revealTerminal}
            onActiveSession={setActiveSession}
          />
        </div>
      </div>

      <StatusBar
        project={project}
        activeFile={active === TRANSCRIPT_TAB ? t.workspace.transcript : active}
        session={activeSession}
        notice={notice?.text ?? null}
        noticeDetails={notice?.details}
        onRevealNotice={notice?.reveal ? () => void window.frameshell.timeline.revealExport(notice.reveal!) : undefined}
        onDismissNotice={notice?.sticky ? () => setNoticeState(null) : undefined}
        setup={setup}
        agentTargets={terminal.collapsed ? connectedAgents : []}
        onShowTerminal={revealTerminal}
      />
      {sidebarViews(image).filter(({ id }) => detached.has(id)).map(({ id, label }) => (
        <PanelWindow key={id} panel={id} title={t.workspace.windowTitle(label, project.name)} onClosed={() => setPanelDetached(id, false)}>
          <ProposalBar />
          <SidebarWindow view={id} onDock={() => setPanelDetached(id, false)} onOpenFile={browseFile} activeFile={active} mediaUrl={project.mediaUrl} />
        </PanelWindow>
      ))}
      {dropping && (
        <div className="drop-target" aria-hidden="true">
          <p>{t.workspace.dropToImport}</p>
        </div>
      )}
    </div>
  );
}

/** The workspace panel `target` is in, from its slot's `data-panel`; null outside every panel. */
function panelAt(target: EventTarget | null): WorkspacePanel | null {
  return (elementOf(target)?.closest("[data-panel]")?.getAttribute("data-panel") as WorkspacePanel | null | undefined) ?? null;
}

/**
 * Whether Cmd/Ctrl+L at `target` is "Chat about this". Monaco runs it as its own
 * action (it knows the scene under the caret); in a terminal on Linux and
 * Windows, Ctrl+L stays the shell's clear-screen.
 */
function askKeyApplies(target: EventTarget | null): boolean {
  const element = elementOf(target);
  if (!element) return true;
  if (element.closest(".monaco-editor")) return false;
  return isMac || !element.closest(".xterm");
}

/** A folded panel's edge strip. With `text` it shows `mark` and the name instead of the chevron, for a panel people should find. */
function CollapsedRail({
  side,
  label,
  shortcut,
  onExpand,
  mark,
  text,
}: {
  side: "left" | "right";
  label: string;
  shortcut: string;
  onExpand: () => void;
  mark?: ReactNode;
  text?: string;
}) {
  return (
    <button className={`rail rail-${side}${text ? " rail-labelled" : ""}`} aria-label={label} data-tip={label} data-tip-key={shortcut} onClick={onExpand}>
      {text ? (
        <>
          {mark}
          <span className="rail-label">{text}</span>
        </>
      ) : (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d={side === "left" ? "M6 3l5 5-5 5" : "M10 3L5 8l5 5"} fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      )}
    </button>
  );
}

/** The project is in a folder a cloud service syncs: say what that costs, until dismissed. */
function SyncWarning({ synced }: { synced: { service: string; root: string } }) {
  const [shown, setShown] = useState(true);
  if (!shown) return null;
  return (
    <div className="sync-warning" role="status">
      <p>{rich(t.workspace.synced(synced.service), { root: <code>{synced.root}</code> })}</p>
      <button className="link" onClick={() => setShown(false)}>
        {t.workspace.hide}
      </button>
      <button className="link" onClick={() => void window.frameshell.project.dismissSyncWarning().then(() => setShown(false))}>
        {t.workspace.dontShowAgain}
      </button>
    </div>
  );
}

/** How long a finished setup's last line stays in the status bar, ms. A failure stays until the next change. */
const SETUP_DONE_MS = 8000;

/** Background setup of a project created from videos, as main reports it. */
function useProjectSetup(): ProjectSetup | null {
  const [setup, setSetup] = useState<ProjectSetup | null>(null);
  useEffect(() => {
    void window.frameshell.project.setup().then(setSetup);
    return window.frameshell.project.onSetup(setSetup);
  }, []);
  useEffect(() => {
    if (setup?.state !== "done") return;
    const timer = setTimeout(() => setSetup(null), SETUP_DONE_MS);
    return () => clearTimeout(timer);
  }, [setup]);
  return setup;
}
