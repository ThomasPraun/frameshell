// Watching a finished export or cover in an editor tab (#825), pure.

const VIDEO = new Set(["mp4", "webm", "mov"]);
const IMAGE = new Set(["png", "jpg", "jpeg", "webp", "gif"]);

/**
 * How an editor tab shows project file `path`: `video` or `image` for a file under `exports/` the media protocol
 * serves there (a finished export, a cover, a frame), null for anything else (a text editor, or "no editor").
 */
export function exportMediaKind(path: string): "video" | "image" | null {
  if (!path.startsWith("exports/")) return null;
  const ext = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase();
  if (ext === undefined) return null;
  return VIDEO.has(ext) ? "video" : IMAGE.has(ext) ? "image" : null;
}
