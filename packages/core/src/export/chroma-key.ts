// Chroma key tables of an export (ADR 0057): the colour and alpha tables of each distinct key a timeline draws with,
// written as `.cube` files for ffmpeg `lut3d` in the work directory. The compiler only names the files.
import { createHash } from "node:crypto";
import { type Timeline, chromaKeyId, chromaKeyOf, chromaKeyTables, cubeText } from "@frameshell/schema";

/** Work-directory files of one chroma key's tables. */
export interface ChromaKeyFile {
  /** Table of the colour left once the screen's is out. */
  color: string;
  /** Table of the alpha, as a grey. */
  alpha: string;
}

/** The chroma keys of one export: `files` by `chromaKeyId` for the compiler, `contents` by file name for the work directory. */
export interface ChromaKeyFiles {
  files: ReadonlyMap<string, ChromaKeyFile>;
  contents: Record<string, string>;
}

/** The tables of every chroma key the media clips on the video tracks of `timeline` (flattened) draw with. */
export function chromaKeyFiles(timeline: Timeline): ChromaKeyFiles {
  const files = new Map<string, ChromaKeyFile>();
  const contents: Record<string, string> = {};
  for (const track of timeline.tracks) {
    if (track.kind !== "video") continue;
    for (const clip of track.clips) {
      const key = chromaKeyOf(clip);
      if (!key || files.has(chromaKeyId(key))) continue;
      const name = `key-${createHash("sha256").update(chromaKeyId(key)).digest("hex").slice(0, 16)}`;
      const file = { color: `${name}-color.cube`, alpha: `${name}-alpha.cube` };
      const tables = chromaKeyTables(key);
      files.set(chromaKeyId(key), file);
      contents[file.color] = cubeText(tables.color);
      contents[file.alpha] = cubeText(tables.alpha);
    }
  }
  return { files, contents };
}
