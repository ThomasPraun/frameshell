import type { AssetInfo, TimelineView } from "@frameshell/protocol";
import {
  type FormatEntry,
  FormatEntrySchema,
  type ResolvedFormat,
  formatOf,
  formatProblems,
  formatTimeline,
  projectFormats,
} from "@frameshell/schema/formats";
import { useEffect, useMemo, useRef, useState } from "react";
import { withSolo } from "../audition/model.js";
import { useMixSolo } from "../audition/mix-solo.js";
import { useTrackSolo, withTrackSolo } from "../timeline/track-solo.js";
import { SELECTION_TIMELINE } from "../selection.js";
import {
  timelineState,
  useTimelineView,
  watchTimeline,
} from "../timeline/useTimelineView.js";
import { type Program, compileProgram } from "./program.js";
import { useAudioBakes } from "./useAudioBakes.js";
import { useClipRenders } from "./useClipRenders.js";
import { useGradeTables } from "./useGradeTables.js";
import { useSubjectMattes } from "./useSubjectMattes.js";

/** Poll `asset.list` this often while an asset is still ingesting (until daemon asset events). */
const INGEST_POLL_MS = 2_000;

/** Nested clip sources the preview can follow: `timelines/<id>.json`, the files `timeline.show` reads by id. */
const NESTED_SOURCE = /^timelines\/([A-Za-z0-9][A-Za-z0-9_-]*)\.json$/;

/**
 * The {@link Program} of the timeline the timeline panel shows, live: from
 * the shared timeline feeds (one read per change for every panel; nested
 * timelines on their own feeds) and `asset.list`, re-read on each revision
 * and while proxies are being built. Null until both are known. `format`: the project format shown (ADR 0027), absent
 * for the primary: its layout, the clips with their overrides there, and its generated-clip renders. While the Audition
 * dialog plays a music candidate in the mix, that candidate's solo applies (`audition/mix-solo.ts`).
 */
export function useProgram(format?: ResolvedFormat): Program | null {
  const { view: stored } = useTimelineView(SELECTION_TIMELINE);
  const assets = useAssets(stored?.revision ?? null);
  const resolution = useResolution();
  const storedNested = useNestedViews(stored);
  const renders = useClipRenders(stored, storedNested, format?.id);
  const bakes = useAudioBakes(stored, storedNested);
  const mattes = useSubjectMattes(stored, storedNested, assets);
  const grades = useGradeTables(stored, storedNested);
  const solo = useMixSolo();
  const tracks = useTrackSolo();
  const { view: formatted, nested } = useMemo(
    () => viewsInFormat(stored, storedNested, format?.id),
    [stored, storedNested, format?.id],
  );
  // "Play in the mix" (#803) and the headphones of a track header: what is heard changes in the preview only.
  const view = useMemo(
    () => (formatted ? withSolo(withTrackSolo(formatted, tracks), solo) : formatted),
    [formatted, solo, tracks],
  );
  return useMemo(
    () =>
      view && assets
        ? compileProgram(view, assets, {
            resolution,
            nested,
            renders,
            bakes,
            mattes,
            grades,
            ...(format ? { format } : {}),
          })
        : null,
    [view, assets, resolution, nested, renders, bakes, mattes, grades, format],
  );
}

/**
 * `view` and its nested views as they play in project format `id` (ADR 0027 overrides, `formatTimeline`), what
 * export lays out there; as given when `id` is absent (the primary).
 */
export function viewsInFormat(
  view: TimelineView | null,
  nested: ReadonlyMap<string, TimelineView>,
  id: string | undefined,
): { view: TimelineView | null; nested: ReadonlyMap<string, TimelineView> } {
  if (id === undefined || !view) return { view, nested };
  return {
    view: formatTimeline(view, id),
    nested: new Map(
      [...nested].map(([source, inner]) => [source, formatTimeline(inner, id)]),
    ),
  };
}

/**
 * Views of every timeline `root` nests, directly or through other nested
 * timelines, by clip `source`, followed live on the shared feeds. A source
 * not read yet (or unreadable) is absent: the preview shows a placeholder.
 */
export function useNestedViews(
  root: TimelineView | null,
): ReadonlyMap<string, TimelineView> {
  const [version, setVersion] = useState(0);
  const watched = useRef(new Map<string, () => void>());
  const reachable = useMemo(() => {
    const found = new Map<string, TimelineView | null>();
    const queue = root ? [root] : [];
    while (queue.length > 0) {
      for (const track of queue.pop()!.tracks) {
        for (const clip of track.clips) {
          const source = clip.type === "timeline" ? clip["source"] : undefined;
          if (typeof source !== "string" || found.has(source)) continue;
          const id = NESTED_SOURCE.exec(source)?.[1];
          const view = id ? timelineState(id).view : null;
          found.set(source, view);
          if (view) queue.push(view);
        }
      }
    }
    return found;
    // `version` re-reads the feeds' states after any of them changes.
  }, [root, version]);

  useEffect(() => {
    const ids = new Set(
      [...reachable.keys()].flatMap(
        (source) => NESTED_SOURCE.exec(source)?.[1] ?? [],
      ),
    );
    for (const [id, stop] of watched.current) {
      if (ids.has(id)) continue;
      stop();
      watched.current.delete(id);
    }
    for (const id of ids)
      if (!watched.current.has(id))
        watched.current.set(
          id,
          watchTimeline(id, () => setVersion((n) => n + 1)),
        );
  }, [reachable]);

  useEffect(() => {
    const current = watched.current;
    return () => {
      for (const stop of current.values()) stop();
      current.clear();
    };
  }, []);

  return useMemo(() => {
    const views = new Map<string, TimelineView>();
    for (const [source, view] of reachable) if (view) views.set(source, view);
    return views;
  }, [reachable]);
}

/** `asset.list` of the project, re-read on each timeline `revision` and while proxies are being built; null until known. */
export function useAssets(
  revision: number | null,
): ReadonlyMap<string, AssetInfo> | null {
  const [assets, setAssets] = useState<{
    key: string;
    map: ReadonlyMap<string, AssetInfo>;
  } | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const poll = async () => {
      let list: AssetInfo[];
      try {
        list = await window.frameshell.media.assets();
      } catch {
        list = [];
      }
      if (disposed) return;
      // Same list, same map: the program is not recompiled (nor re-sent to the engine).
      const key = JSON.stringify(
        list.map((a) => [
          a.path,
          a.hash,
          a.state,
          a.proxy,
          a.sidecar?.path ?? null,
          a.media?.video ?? null,
        ]),
      );
      setAssets((current) =>
        current?.key === key
          ? current
          : { key, map: new Map(list.map((a) => [a.path, a])) },
      );
      if (list.some((a) => a.state === "pending" || a.state === "processing"))
        timer = setTimeout(() => void poll(), INGEST_POLL_MS);
    };
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [revision]);
  return assets?.map ?? null;
}

/** What a project makes (ADR 0017): `image` hides time from the UI. */
export type ProjectKind = "video" | "image";

/** The `frameshell.json` fields the renderer follows. */
interface ProjectConfigView {
  resolution: { width: number; height: number };
  kind: ProjectKind;
  /** Delivery formats (ADR 0027); absent: one, the resolution. */
  formats?: FormatEntry[];
}

const DEFAULT_CONFIG: ProjectConfigView = {
  resolution: { width: 1920, height: 1080 },
  kind: "video",
};

/**
 * `resolution`, `kind` and `formats` of `frameshell.json`, followed live; the defaults
 * (1920x1080, video, one format) until read or when unset. A bad field keeps its last good value.
 */
function useProjectConfig(): ProjectConfigView {
  const [config, setConfig] = useState(DEFAULT_CONFIG);
  useEffect(() => {
    let disposed = false;
    const read = async () => {
      try {
        const raw = JSON.parse(
          await window.frameshell.files.read("frameshell.json"),
        ) as {
          resolution?: { width?: unknown; height?: unknown };
          kind?: unknown;
          formats?: unknown;
        };
        if (disposed) return;
        const { width, height } = raw.resolution ?? {};
        const sized =
          typeof width === "number" &&
          typeof height === "number" &&
          width > 0 &&
          height > 0;
        const kind: ProjectKind = raw.kind === "image" ? "image" : "video";
        setConfig((current) => {
          const resolution =
            sized &&
            (current.resolution.width !== width ||
              current.resolution.height !== height)
              ? { width, height }
              : current.resolution;
          const parsed =
            raw.formats === undefined
              ? undefined
              : FormatEntrySchema.array().safeParse(raw.formats);
          const listed =
            parsed === undefined
              ? undefined
              : parsed.success
                ? parsed.data
                : null;
          const bad =
            listed === null ||
            formatProblems({ kind, resolution, formats: listed }).length > 0;
          const formats =
            bad || JSON.stringify(listed) === JSON.stringify(current.formats)
              ? current.formats
              : (listed ?? undefined);
          if (
            resolution === current.resolution &&
            kind === current.kind &&
            formats === current.formats
          )
            return current;
          return { resolution, kind, ...(formats ? { formats } : {}) };
        });
      } catch {
        // Unreadable or mid-save: keep the last good values.
      }
    };
    void read();
    const off = window.frameshell.files.onChanged((paths) => {
      if (paths.includes("frameshell.json")) void read();
    });
    return () => {
      disposed = true;
      off();
    };
  }, []);
  return config;
}

/** Project frame size from `frameshell.json` `resolution`, followed live; 1920x1080 until read or when unset. */
export function useResolution(): { width: number; height: number } {
  return useProjectConfig().resolution;
}

/** Project kind from `frameshell.json` `kind`, followed live; `video` until read or when unset. */
export function useProjectKind(): ProjectKind {
  return useProjectConfig().kind;
}

/**
 * Formats of the project with their layouts (ADR 0027, `formatOf`), primary first, from `frameshell.json` `formats`,
 * followed live; one, the resolution, when it declares none.
 */
export function useProjectFormats(): ResolvedFormat[] {
  const config = useProjectConfig();
  return useMemo(
    () => projectFormats(config).map((format) => formatOf(config, format.id)!),
    [config],
  );
}
