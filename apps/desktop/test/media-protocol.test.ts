import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MediaRoots, serveMedia } from "../src/main/media-protocol.js";

// Seam under test: the `frameshell-media://` handler (SPEC §3.2) as Electron's protocol.handle calls it, Request in, Response out.

const BYTES = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));

function project(): { root: string; roots: MediaRoots; base: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "frameshell-media-")));
  mkdirSync(join(root, ".frameshell", "proxies"), { recursive: true });
  mkdirSync(join(root, ".frameshell", "history"), { recursive: true });
  writeFileSync(join(root, ".frameshell", "proxies", "abc.mp4"), BYTES);
  writeFileSync(join(root, ".frameshell", "proxies", "abc.pcm"), BYTES);
  writeFileSync(join(root, ".frameshell", "history", "main.jsonl"), "{}");
  writeFileSync(join(root, "frameshell.json"), "{}");
  mkdirSync(join(root, "assets", "logos"), { recursive: true });
  writeFileSync(join(root, "assets", "logos", "logo.PNG"), BYTES);
  writeFileSync(join(root, "assets", "take.mp4"), BYTES);
  const roots = new MediaRoots();
  return { root, roots, base: roots.issue(root) };
}

const get = (url: string, headers: Record<string, string> = {}, method = "GET") => new Request(url, { method, headers });

describe("serveMedia", () => {
  it("serves a proxy whole, with its type and length, and says ranges work", async () => {
    const { roots, base } = project();
    const response = await serveMedia(get(`${base}.frameshell/proxies/abc.mp4`), roots);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("video/mp4");
    expect(response.headers.get("content-length")).toBe("1000");
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(BYTES);
  });

  it("serves cached clip renders (SPEC §6.5) as WebM, but no symlink escaping the cache", async () => {
    const { root, roots, base } = project();
    const clips = join(root, ".frameshell", "cache", "clips");
    mkdirSync(clips, { recursive: true });
    writeFileSync(join(clips, "0123abcd.webm"), BYTES);
    const response = await serveMedia(get(`${base}.frameshell/cache/clips/0123abcd.webm`, { Range: "bytes=0-9" }), roots);
    expect(response.status).toBe(206);
    expect(response.headers.get("content-type")).toBe("video/webm");
    if (process.platform !== "win32") {
      symlinkSync(join(root, "frameshell.json"), join(clips, "escape.webm"));
      expect((await serveMedia(get(`${base}.frameshell/cache/clips/escape.webm`), roots)).status).toBe(403);
    }
    expect((await serveMedia(get(`${base}.frameshell/cache/render/x.mp4`), roots)).status).toBe(403);
  });

  it("serves caption fonts under assets/fonts/ (ADR 0028), not other font files", async () => {
    const { root, roots, base } = project();
    mkdirSync(join(root, "assets", "fonts"), { recursive: true });
    writeFileSync(join(root, "assets", "fonts", "Brand.ttf"), BYTES);
    writeFileSync(join(root, "assets", "fonts", "Brand.woff2"), BYTES);
    writeFileSync(join(root, "assets", "Loose.ttf"), BYTES);
    const response = await serveMedia(get(`${base}assets/fonts/Brand.ttf`), roots);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("font/ttf");
    expect((await serveMedia(get(`${base}assets/fonts/Brand.woff2`), roots)).status).toBe(403);
    expect((await serveMedia(get(`${base}assets/Loose.ttf`), roots)).status).toBe(403);
  });

  it("serves subject mattes (ADR 0032) as MP4 ranges, not their records", async () => {
    const { root, roots, base } = project();
    const mattes = join(root, ".frameshell", "cache", "mattes");
    mkdirSync(mattes, { recursive: true });
    writeFileSync(join(mattes, "0123-m1-abcd.mp4"), BYTES);
    writeFileSync(join(mattes, "0123-m1-abcd.json"), "{}");
    const response = await serveMedia(get(`${base}.frameshell/cache/mattes/0123-m1-abcd.mp4`, { Range: "bytes=0-9" }), roots);
    expect(response.status).toBe(206);
    expect(response.headers.get("content-type")).toBe("video/mp4");
    expect((await serveMedia(get(`${base}.frameshell/cache/mattes/0123-m1-abcd.json`), roots)).status).toBe(403);
  });

  it("serves baked audio effects (ADR 0031) as raw PCM ranges, nothing else from their folder", async () => {
    const { root, roots, base } = project();
    const baked = join(root, ".frameshell", "audio-fx");
    mkdirSync(baked, { recursive: true });
    writeFileSync(join(baked, "0123-x1.pcm"), BYTES);
    writeFileSync(join(baked, "notes.txt"), "x");
    const response = await serveMedia(get(`${base}.frameshell/audio-fx/0123-x1.pcm`, { Range: "bytes=10-19" }), roots);
    expect(response.status).toBe(206);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(BYTES.subarray(10, 20));
    expect((await serveMedia(get(`${base}.frameshell/audio-fx/notes.txt`), roots)).status).toBe(403);
  });

  it("serves thumbnails and the project's sounds, not its source videos (they play their proxy)", async () => {
    const { root, roots, base } = project();
    mkdirSync(join(root, ".frameshell", "thumbs", "abc"), { recursive: true });
    writeFileSync(join(root, ".frameshell", "thumbs", "abc", "0000.jpg"), BYTES);
    writeFileSync(join(root, "assets", "song.mp3"), BYTES);
    expect((await serveMedia(get(`${base}.frameshell/thumbs/abc/0000.jpg`), roots)).headers.get("content-type")).toBe("image/jpeg");
    expect((await serveMedia(get(`${base}assets/song.mp3`), roots)).headers.get("content-type")).toBe("audio/mpeg");
    expect((await serveMedia(get(`${base}assets/take.mp4`), roots)).status).toBe(403);
  });

  it("answers a byte range with 206 and exactly those bytes", async () => {
    const { roots, base } = project();
    const response = await serveMedia(get(`${base}.frameshell/proxies/abc.pcm`, { Range: "bytes=100-199" }), roots);
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 100-199/1000");
    expect(response.headers.get("content-length")).toBe("100");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(BYTES.subarray(100, 200));
  });

  it("clamps an open or overlong range to the end of the file, and serves a suffix range", async () => {
    const { roots, base } = project();
    const open = await serveMedia(get(`${base}.frameshell/proxies/abc.mp4`, { Range: "bytes=990-" }), roots);
    expect(open.headers.get("content-range")).toBe("bytes 990-999/1000");
    expect(Buffer.from(await open.arrayBuffer())).toEqual(BYTES.subarray(990));
    const long = await serveMedia(get(`${base}.frameshell/proxies/abc.mp4`, { Range: "bytes=995-5000" }), roots);
    expect(long.headers.get("content-range")).toBe("bytes 995-999/1000");
    const suffix = await serveMedia(get(`${base}.frameshell/proxies/abc.mp4`, { Range: "bytes=-10" }), roots);
    expect(Buffer.from(await suffix.arrayBuffer())).toEqual(BYTES.subarray(990));
  });

  it("refuses a range past the end with 416 and the file size", async () => {
    const { roots, base } = project();
    const response = await serveMedia(get(`${base}.frameshell/proxies/abc.mp4`, { Range: "bytes=1000-1001" }), roots);
    expect(response.status).toBe(416);
    expect(response.headers.get("content-range")).toBe("bytes */1000");
  });

  it("serves only derived preview media: project files, other daemon state and escapes are forbidden", async () => {
    const { root, roots, base } = project();
    symlinkSync(join(root, "frameshell.json"), join(root, ".frameshell", "proxies", "link.mp4"));
    for (const path of [
      "frameshell.json",
      ".frameshell/history/main.jsonl",
      ".frameshell/proxies/../history/main.jsonl",
      ".frameshell/proxies/%2e%2e/history/main.jsonl",
      ".frameshell/proxies/link.mp4",
    ]) {
      const response = await serveMedia(get(`${base}${path}`), roots);
      expect(response.status, path).toBe(403);
    }
  });

  it("serves still images from assets/ for overlays, and no other asset (footage plays from proxies)", async () => {
    const { roots, base } = project();
    const image = await serveMedia(get(`${base}assets/logos/logo.PNG`), roots);
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect((await serveMedia(get(`${base}assets/take.mp4`), roots)).status).toBe(403);
    expect((await serveMedia(get(`${base}assets/../frameshell.json`), roots)).status).toBe(403);
  });

  it("answers 404 for a missing proxy and for a project that is no longer open", async () => {
    const { roots, base } = project();
    expect((await serveMedia(get(`${base}.frameshell/proxies/nope.mp4`), roots)).status).toBe(404);
    roots.revoke(base);
    expect((await serveMedia(get(`${base}.frameshell/proxies/abc.mp4`), roots)).status).toBe(404);
  });

  it("lets the renderer's workers read cross-origin: CORS headers and preflight", async () => {
    const { roots, base } = project();
    const response = await serveMedia(get(`${base}.frameshell/proxies/abc.mp4`, { Range: "bytes=0-9" }), roots);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-expose-headers")).toContain("Content-Range");
    const preflight = await serveMedia(get(`${base}.frameshell/proxies/abc.mp4`, {}, "OPTIONS"), roots);
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-headers")).toContain("Range");
  });

  it("issues a distinct base URL per open project", () => {
    const roots = new MediaRoots();
    const a = roots.issue("/tmp/a");
    const b = roots.issue("/tmp/b");
    expect(a).toMatch(/^frameshell-media:\/\/[0-9a-f]{16,}\/$/);
    expect(b).not.toBe(a);
  });
});
