import type { SidebarView } from "../../../shared/layout.js";
import { t } from "../i18n.js";
import { panelShortcut } from "../shortcuts.js";
import { AngleViewer } from "./AngleViewer.js";
import { DetachButton, DockedElsewhere } from "./DetachControls.js";
import { Explorer } from "./Explorer.js";
import { HistoryPanel } from "./HistoryPanel.js";
import { MediaPanel } from "./MediaPanel.js";
import { PanelHeader } from "./PanelHeader.js";
import { PeoplePanel } from "./PeoplePanel.js";
import { PluginsPanel } from "./PluginsPanel.js";
import { ReviewSwitch } from "./ReviewSwitch.js";
import { ShootPanel } from "./ShootPanel.js";
import { TeleprompterPanel } from "./TeleprompterPanel.js";

/** The sidebar's views, in tab order, with their names. */
export const SIDEBAR_VIEWS: readonly { id: SidebarView; label: string }[] = [
  { id: "explorer", label: t.workspace.explorer },
  { id: "media", label: t.workspace.media },
  { id: "history", label: t.workspace.history },
  { id: "plugins", label: t.workspace.plugins },
  { id: "angles", label: t.workspace.angles },
  { id: "people", label: t.workspace.people },
  { id: "shoot", label: t.workspace.shoot },
  { id: "teleprompter", label: t.workspace.teleprompter },
];

/**
 * The views an image project (ADR 0017) offers: no one speaks or is recorded in a picture and no cameras cut to
 * each other, so no Angles, People, Shoot or Teleprompter view.
 */
export function sidebarViews(image: boolean): readonly { id: SidebarView; label: string }[] {
  return image ? SIDEBAR_VIEWS.filter(({ id }) => id !== "angles" && id !== "people" && id !== "shoot" && id !== "teleprompter") : SIDEBAR_VIEWS;
}

/** Name of a sidebar view, as its tab shows it. */
export function sidebarLabel(view: SidebarView): string {
  return SIDEBAR_VIEWS.find(({ id }) => id === view)?.label ?? view;
}

/**
 * Left column: explorer, media, history, plugins, angles, people, shoot and teleprompter as switchable views. Each view
 * can move to its own window (ADR 0012); its tab then shows where it went.
 */
export function Sidebar({
  image,
  view: asked,
  onView,
  onCollapse,
  onOpenFile,
  activeFile,
  mediaUrl,
  detached,
  onDetach,
}: {
  /** An image project: the views that need sound or faces are left out. */
  image: boolean;
  view: SidebarView;
  onView: (view: SidebarView) => void;
  onCollapse: () => void;
  onOpenFile: (path: string) => void;
  activeFile: string | null;
  /** Base URL of the project's derived media, for the angle viewer. */
  mediaUrl: string;
  /** Views shown in their own window. */
  detached: ReadonlySet<SidebarView>;
  /** Move a view to its own window (`true`) or dock it back. */
  onDetach: (view: SidebarView, detached: boolean) => void;
}) {
  const views = sidebarViews(image);
  const view = views.some(({ id }) => id === asked) ? asked : "explorer";
  const label = sidebarLabel(view).toLowerCase();
  return (
    <div className="sidebar-split">
      <ViewRail views={views} view={view} detached={detached} onView={onView} />
      <div className="sidebar-view">
        <PanelHeader
          onCollapse={onCollapse}
          collapseLabel={t.workspace.hideSidebar}
          collapseKey={panelShortcut("sidebar")}
          collapseSide="left"
          actions={
            <DetachButton name={label} detached={false} disabled={detached.has(view)} onClick={() => onDetach(view, true)} testId="sidebar-detach" />
          }
        >
          <span className="panel-title">{sidebarLabel(view)}</span>
        </PanelHeader>
        <div className="panel-body">
          {detached.has(view) ? (
            <DockedElsewhere title={sidebarLabel(view)} onBringBack={() => onDetach(view, false)} />
          ) : (
            <SidebarViewBody view={view} onOpenFile={onOpenFile} activeFile={activeFile} mediaUrl={mediaUrl} onShowPeople={() => onView("people")} onShowPlugins={() => onView("plugins")} />
          )}
        </div>
      </div>
    </div>
  );
}

/** Icon of each view, 16 x 16, drawn with a stroke. */
const ICONS: Record<SidebarView, string> = {
  explorer: "M1.75 4a1 1 0 0 1 1-1h3.4l1.5 1.75h5.6a1 1 0 0 1 1 1v6.25a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1z",
  media: "M1.75 3.25h12.5v9.5H1.75zM1.75 10.5l3.5-3 2.75 2.25 2.5-2 3.75 3M10.75 5.75h.01",
  history: "M2.5 8a5.5 5.5 0 1 0 1.75-4M2 2.25v2.5h2.5M8 5v3.25l2.25 1.5",
  plugins: "M5.5 1.75v3M10.5 1.75v3M3.5 4.75h9V8a4.5 4.5 0 0 1-9 0zM8 12.5v2",
  angles: "M1.75 2.75h5.5v4.5h-5.5zM8.75 2.75h5.5v4.5h-5.5zM1.75 8.75h5.5v4.5h-5.5zM8.75 8.75h5.5v4.5h-5.5z",
  people: "M6 7.25a2.25 2.25 0 1 0 0-4.5 2.25 2.25 0 0 0 0 4.5zM1.75 13.25a4.25 4.25 0 0 1 8.5 0M10.5 3a2.25 2.25 0 0 1 0 4.25M12 9.5a4.25 4.25 0 0 1 2.25 3.75",
  shoot: "M1.75 4.25h8.5v7.5h-8.5zM10.25 7l4-2.25v6.5L10.25 9",
  teleprompter: "M2 2.75h12v8.5H2zM4.5 5.5h7M4.5 8.25h4.5M8 11.25v2.5M5.5 13.75h5",
};

/** The sidebar's views as a column of icons, every one in sight at any width (#736); the name shows on hover. */
function ViewRail({
  views,
  view,
  detached,
  onView,
}: {
  views: readonly { id: SidebarView; label: string }[];
  view: SidebarView;
  detached: ReadonlySet<SidebarView>;
  onView: (view: SidebarView) => void;
}) {
  return (
    <div className="sidebar-rail" role="tablist" aria-orientation="vertical" aria-label={t.workspace.sidebarViews}>
      {views.map(({ id, label: name }) => (
        <button
          key={id}
          role="tab"
          aria-selected={view === id}
          aria-label={name}
          className={`rail-tab${view === id ? " is-active" : ""}${detached.has(id) ? " is-detached" : ""}`}
          data-tip={detached.has(id) ? t.workspace.inOwnWindow(name) : name}
          onClick={() => onView(id)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
            <path d={ICONS[id]} />
          </svg>
        </button>
      ))}
    </div>
  );
}

/** A sidebar view in its own window: its name, a way back, and the view. */
export function SidebarWindow({
  view,
  onDock,
  onOpenFile,
  activeFile,
  mediaUrl,
}: {
  view: SidebarView;
  onDock: () => void;
  onOpenFile: (path: string) => void;
  activeFile: string | null;
  mediaUrl: string;
}) {
  const label = sidebarLabel(view);
  return (
    <div className="panel sidebar-window">
      <PanelHeader actions={<DetachButton name={label.toLowerCase()} detached onClick={onDock} testId="sidebar-detach" />}>
        <span className="panel-title">{label}</span>
      </PanelHeader>
      <div className="panel-body">
        <SidebarViewBody view={view} onOpenFile={onOpenFile} activeFile={activeFile} mediaUrl={mediaUrl} />
      </div>
    </div>
  );
}

function SidebarViewBody({
  view,
  onOpenFile,
  activeFile,
  mediaUrl,
  onShowPeople,
  onShowPlugins,
}: {
  view: SidebarView;
  onOpenFile: (path: string) => void;
  activeFile: string | null;
  mediaUrl: string;
  /** Switch the sidebar to People; absent in a view's own window. */
  onShowPeople?: () => void;
  /** Switch the sidebar to Plugins; absent in a view's own window. */
  onShowPlugins?: () => void;
}) {
  if (view === "explorer") return <Explorer onOpenFile={onOpenFile} activeFile={activeFile} />;
  if (view === "media") return <MediaPanel onOpenFile={onOpenFile} activeFile={activeFile} mediaUrl={mediaUrl} />;
  if (view === "history") {
    return (
      <>
        <ReviewSwitch />
        <HistoryPanel />
      </>
    );
  }
  if (view === "angles") return <AngleViewer mediaUrl={mediaUrl} />;
  if (view === "people") return <PeoplePanel mediaUrl={mediaUrl} />;
  if (view === "shoot") return <ShootPanel onShowPeople={onShowPeople} onShowPlugins={onShowPlugins} />;
  if (view === "teleprompter") return <TeleprompterPanel />;
  return <PluginsPanel />;
}
