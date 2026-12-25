import type { MouseEvent, ReactNode } from "react";
import type { HistoryCommand } from "../../../shared/api.js";
import { t } from "../i18n.js";
import { isMac, shortcutLabel } from "../shortcuts.js";
import type { EditCommand } from "../timeline/edit.js";

/** What the toolbar over the lanes reads and does; the lanes own every state behind it. */
export interface TimelineToolsProps {
  /** An image project: no time to cut, so the cutting tools stay out. */
  image: boolean;
  anySelected: boolean;
  blade: boolean;
  onBlade: () => void;
  onHistory: (command: HistoryCommand) => void;
  onCommand: (command: EditCommand) => void;
  onDuplicate: () => void;
  /** Opens the menu of texts under the pressed button. */
  onText: (event: MouseEvent<HTMLButtonElement>) => void;
  snapping: boolean;
  onSnapping: () => void;
  rippling: boolean;
  onRippling: () => void;
  canSubtitle: boolean;
  onSubtitles: () => void;
  onZoomOut: () => void;
  onZoomFit: () => void;
  onZoomIn: () => void;
  onShortcuts: () => void;
}

/** Hand editing in sight: the commands the lanes also take as keys and context menu entries, then snapping and zoom. */
export function TimelineTools(props: TimelineToolsProps) {
  const { image, anySelected } = props;
  return (
    <div className="timeline-tools" role="toolbar" aria-label={t.timeline.toolsLabel} data-testid="timeline-tools">
      <div className="timeline-tool-group">
        <Tool label={t.timeline.undoTool} tipKey={shortcutLabel("Mod+Z")} onClick={() => props.onHistory("undo")} path="M6 3 2.5 6.5 6 10M3 6.5h6.5a3.5 3.5 0 0 1 0 7H7" />
        <Tool label={t.timeline.redoTool} tipKey={shortcutLabel(isMac ? "Mod+Shift+Z" : "Mod+Y")} onClick={() => props.onHistory("redo")} path="M10 3l3.5 3.5L10 10M13 6.5H6.5a3.5 3.5 0 0 0 0 7H9" />
      </div>
      {!image && (
        <div className="timeline-tool-group">
          <Tool label={t.timeline.splitTool} tip={t.timeline.splitToolTitle} tipKey="S" text onClick={() => props.onCommand({ kind: "split" })}>
            <circle cx="4" cy="4" r="1.9" />
            <circle cx="4" cy="12" r="1.9" />
            <path d="M5.6 5.1 14 11.5M5.6 10.9 14 4.5" />
          </Tool>
          <Tool label={t.timeline.bladeTool} tip={t.timeline.bladeToolTitle} tipKey="B" pressed={props.blade} onClick={props.onBlade}>
            <path d="M8 1.5v13" strokeDasharray="2 1.6" />
            <path d="M5.5 4.5h-4v7h4M10.5 4.5h4v7h-4" />
          </Tool>
          <Tool label={t.timeline.trimStartToPlayhead} tipKey="[" onClick={() => props.onCommand({ kind: "trim", side: "head" })} path="M5 2v12M8 4.5h6v7H8M2.5 6 .8 8l1.7 2" />
          <Tool label={t.timeline.trimEndToPlayhead} tipKey="]" onClick={() => props.onCommand({ kind: "trim", side: "tail" })} path="M11 2v12M8 4.5H2v7h6M13.5 6l1.7 2-1.7 2" />
        </div>
      )}
      <div className="timeline-tool-group">
        {!image && (
          <Tool label={t.timeline.duplicateTool} tipKey={shortcutLabel("Mod+D")} disabled={!anySelected} onClick={props.onDuplicate}>
            <rect x="2" y="2" width="8.5" height="8.5" rx="1.2" />
            <path d="M13 5.5h.3a.7.7 0 0 1 .7.7v7.1a.7.7 0 0 1-.7.7H6.2a.7.7 0 0 1-.7-.7V13" />
          </Tool>
        )}
        <Tool label={t.timeline.deleteTool} tipKey={shortcutLabel("Delete")} disabled={!anySelected} onClick={() => props.onCommand({ kind: "delete", ripple: false })} path="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.7 6.5v4.5M9.3 6.5v4.5" />
        {!image && (
          <Tool
            label={t.timeline.rippleDeleteTool}
            tipKey={shortcutLabel("Shift+Delete")}
            disabled={!anySelected}
            onClick={() => props.onCommand({ kind: "delete", ripple: true })}
            path="M1.5 3v10M14.5 3v10M3.5 8h3.2M5.3 6.3 7 8 5.3 9.7M12.5 8H9.3M10.7 6.3 9 8l1.7 1.7"
          />
        )}
      </div>
      <div className="timeline-tool-group">
        <Tool label={t.timeline.snapping} tip={t.timeline.snappingTitle(isMac)} pressed={props.snapping} onClick={props.onSnapping} path="M4 2.5v6a4 4 0 0 0 8 0v-6M4 5.5h2.5M9.5 5.5H12" />
        <Tool label={t.timeline.rippleTrim} tip={t.timeline.rippleTrimTitle} pressed={props.rippling} onClick={props.onRippling} path="M2 4.5h5v7H2M9 4.5h5v7H9M7 8h2M11.5 8l-1.5-1.5M11.5 8L10 9.5" />
        {!image && (
          <Tool label={t.timeline.textTool} tip={t.timeline.textToolTitle} text menu onClick={props.onText} path="M3 4.5V3h10v1.5M8 3v10M6.2 13h3.6" />
        )}
        <Tool label={t.timeline.addSubtitleTrack} tip={t.timeline.addSubtitleTitle} disabled={!props.canSubtitle} onClick={props.onSubtitles}>
          <rect x="1.75" y="3.25" width="12.5" height="9.5" rx="1.5" />
          <path d="M4.5 9.5h3.5M9.5 9.5h2M4.5 7h1.5M7.5 7h4" />
        </Tool>
      </div>
      <div className="timeline-tool-group timeline-tools-end" role="group" aria-label={t.timeline.zoomGroup}>
        <Tool label={t.timeline.zoomOut} tip={t.timeline.zoomOutTitle} onClick={props.onZoomOut} path="M4 8h8" />
        <Tool label={t.timeline.zoomFit} tip={t.timeline.zoomFitTitle} onClick={props.onZoomFit} path="M2 5V2h3M11 2h3v3M14 11v3h-3M5 14H2v-3" />
        <Tool label={t.timeline.zoomIn} tip={t.timeline.zoomInTitle} onClick={props.onZoomIn} path="M4 8h8M8 4v8" />
        <Tool label={t.shortcuts.title} tipKey="?" onClick={props.onShortcuts}>
          <rect x="1.5" y="4" width="13" height="8.5" rx="1.5" />
          <path d="M4 6.7h.5M6.7 6.7h.6M9.2 6.7h.6M11.7 6.7h.5M5 9.8h6" />
        </Tool>
      </div>
    </div>
  );
}

function Tool({
  label,
  tip = label,
  tipKey,
  text = false,
  menu = false,
  pressed,
  disabled = false,
  onClick,
  path,
  children,
}: {
  label: string;
  tip?: string;
  tipKey?: string;
  /** Show the label beside the icon. */
  text?: boolean;
  /** It opens a menu. */
  menu?: boolean;
  /** Set on a switch: whether it is on. */
  pressed?: boolean;
  disabled?: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  path?: string;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`icon-button timeline-tool${text ? " with-text" : ""}${pressed ? " on" : ""}`}
      aria-label={label}
      aria-pressed={pressed}
      aria-haspopup={menu ? "menu" : undefined}
      data-tip={tip}
      data-tip-key={tipKey}
      disabled={disabled}
      onClick={onClick}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        {path ? <path d={path} /> : children}
      </svg>
      {text && <span>{label}</span>}
    </button>
  );
}
