import { createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

/** Largest take downloaded, bytes: far over 30 s of 4K, so only a wrong answer reaches it. */
export const MAX_TAKE_BYTES = 2 * 1024 ** 3;
const MAX_REDIRECTS = 5;
/** A download that takes longer is stuck. */
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;

/** Options of {@link downloadTake}. */
export interface DownloadOptions {
  signal: AbortSignal;
  /** Default {@link MAX_TAKE_BYTES}. */
  maxBytes?: number;
  /** Default the global `fetch`; tests answer without a network. */
  fetch?: typeof fetch;
  /** 0..1, when the server says how long the file is. */
  progress?: (fraction: number) => void;
}

/** Write the file at `url` to `path`, over HTTPS at every redirect and up to `maxBytes`. Messages never hold the address: it may be signed. */
export async function downloadTake(url: string, path: string, options: DownloadOptions): Promise<void> {
  const { maxBytes = MAX_TAKE_BYTES, fetch: get = fetch } = options;
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]);
  let target = httpsUrl(url);
  let response: Response;
  for (let hop = 0; ; hop++) {
    response = await get(target, { redirect: "manual", signal }).catch((error: unknown) => {
      if (signal.aborted) throw error;
      throw new Error("The take could not be downloaded: no answer from the server.");
    });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !location) break;
    await response.body?.cancel();
    if (hop === MAX_REDIRECTS) throw new Error("The take could not be downloaded: too many redirects.");
    target = httpsUrl(location, target);
  }
  if (!response.ok || !response.body) throw new Error(`The take could not be downloaded: the server answered ${response.status}.`);
  const tooLarge = () => new Error(`The take is larger than ${maxBytes} bytes and was not kept.`);
  const total = Number(response.headers.get("content-length"));
  if (total > maxBytes) {
    await response.body.cancel();
    throw tooLarge();
  }
  let read = 0;
  const counted = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      read += chunk.length;
      if (read > maxBytes) return done(tooLarge());
      if (total > 0) options.progress?.(Math.min(1, read / total));
      done(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), counted, createWriteStream(path), { signal });
}

function httpsUrl(url: string, base?: URL): URL {
  const parsed = URL.canParse(url, base?.href) ? new URL(url, base) : null;
  if (parsed?.protocol !== "https:") throw new Error("The take could not be downloaded: its address is not https.");
  return parsed;
}
