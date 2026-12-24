import type { AssetInfo } from "@frameshell/protocol";
import { type MouseEvent, useMemo, useState } from "react";
import { askItems } from "../ask/ask-agent.js";
import { placeItems } from "../file-commands.js";
import { t } from "../i18n.js";
import { mediaSrc } from "../preview/media-src.js";
import { useAssets, useProjectKind } from "../preview/useProgram.js";
import { SELECTION_TIMELINE, selection, useSelection } from "../selection.js";
import { type SourceRange, marksOf, rangeOf, useSourceMarks } from "../source/marks.js";
import { formatLength, mediaItems } from "../source/media-list.js";
import { addToTimeline, startMediaDrag } from "../timeline/media-drag.js";
import { useTimelineView } from "../timeline/useTimelineView.js";
import { windowOf } from "../windows.js";
import { contextMenu } from "./ContextMenu.js";

/** The project's videos, sounds and pictures as thumbnails: open one to mark it, drag it to a track. */
export function MediaPanel({ onOpenFile, activeFile, mediaUrl }: { onOpenFile: (path: string) => void; activeFile: string | null; mediaUrl: string }) {
  const { view } = useTimelineView(SELECTION_TIMELINE);
  const assets = useAssets(view?.revision ?? null);
  const image = useProjectKind() === "image";
  const { files } = useSelection();
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  useSourceMarks();
  const used = useMemo(() => new Set((view?.tracks ?? []).flatMap((track) => track.clips.map((clip) => clip["asset"]))), [view]);
  const items = useMemo(() => mediaItems([...(assets?.values() ?? [])], filter), [assets, filter]);

  const choose = () => {
    setError(null);
    window.frameshell.media.choose().catch((reason: Error) => setError(reason.message));
  };
  /** What a drag or a menu on `path` acts on: the selected media when it is among them, else it alone. */
  const actedOn = (path: string) => (files.includes(path) ? items.map((item) => item.path).filter((other) => files.includes(other)) : [path]);
  const rangesOf = (paths: readonly string[]) => {
    const ranges: Record<string, SourceRange> = {};
    for (const path of paths) {
      const range = rangeOf(marksOf(path), assets?.get(path)?.media?.duration ?? 0);
      if (range) ranges[path] = range;
    }
    return ranges;
  };
  const onClick = (event: MouseEvent, path: string) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return selection.toggleFile(path, "explorer");
    selection.selectFiles([path], "explorer");
    onOpenFile(path);
  };
  const onContextMenu = (event: MouseEvent, path: string) => {
    event.preventDefault();
    const paths = actedOn(path);
    if (!files.includes(path)) selection.selectFiles([path], "explorer");
    contextMenu.open(
      event.clientX,
      event.clientY,
      [
        { label: t.editor.open, run: () => onOpenFile(path) },
        ...(image ? [] : [{ label: t.editor.addToTimeline, run: () => void addToTimeline(paths, undefined, rangesOf(paths)) }]),
        ...askItems(),
        ...placeItems(path),
      ],
      windowOf(event.target),
    );
  };

  return (
    <div className="media-panel" data-testid="media-panel">
      <div className="media-bar">
        <button className="button" data-testid="media-import" onClick={choose}>
          {t.media.import}
        </button>
        <input type="search" placeholder={t.media.search} aria-label={t.media.search} value={filter} onChange={(event) => setFilter(event.target.value)} />
      </div>
      {error && (
        <p className="empty" role="alert">
          {error}
        </p>
      )}
      {assets && items.length === 0 && <p className="empty">{filter ? t.media.noneFound : t.media.empty}</p>}
      <ul className="media-grid" aria-label={t.workspace.media}>
        {items.map((asset) => (
          <li key={asset.path}>
            <button
              className={`media-card${files.includes(asset.path) || activeFile === asset.path ? " is-active" : ""}`}
              data-testid="media-card"
              data-path={asset.path}
              data-tip={asset.path}
              draggable={!image}
              onDragStart={(event) => {
                const paths = actedOn(asset.path);
                startMediaDrag(event.dataTransfer, paths, rangesOf(paths));
              }}
              onClick={(event) => onClick(event, asset.path)}
              onContextMenu={(event) => onContextMenu(event, asset.path)}
            >
              <Thumbnail asset={asset} mediaUrl={mediaUrl} />
              {used.has(asset.path) && <span className="media-used" aria-label={t.media.used} data-tip={t.media.used} />}
              {asset.media?.duration ? <span className="media-length">{formatLength(asset.media.duration)}</span> : null}
              <span className="media-name">{asset.path.split("/").pop()}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A still as it is; a video's thumbnail a third in (the first frame is often black); a note for a sound. */
function Thumbnail({ asset, mediaUrl }: { asset: AssetInfo; mediaUrl: string }) {
  const still = asset.media?.video?.still === true;
  const strip = asset.thumbnails;
  const file = strip && strip.count > 0 ? `${strip.dir}/${String(Math.floor(strip.count / 3)).padStart(4, "0")}.jpg` : null;
  const picture = still ? asset.path : file;
  if (picture) return <img className="media-thumb" src={mediaSrc(mediaUrl, picture)} alt="" draggable={false} loading="lazy" />;
  return (
    <span className="media-thumb" data-state={asset.state}>
      <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.2">
        <path d={asset.media && !asset.media.video ? "M6 12V3.5l6-1V11M6 12a1.75 1.75 0 1 1-3.5 0A1.75 1.75 0 0 1 6 12zM12 11a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0z" : "M2 3.5h12v9H2zM5 3.5v9M11 3.5v9"} />
      </svg>
    </span>
  );
}
