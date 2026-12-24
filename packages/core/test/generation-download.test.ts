import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { downloadTake } from "../src/index.js";
import { tempDir } from "./helpers.js";

const answers = (...responses: Response[]) => {
  const asked: string[] = [];
  const get = (async (url: URL) => (asked.push(String(url)), responses.shift()!)) as unknown as typeof fetch;
  return { asked, get };
};
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
const signal = new AbortController().signal;

describe("downloadTake", () => {
  it("follows https redirects and writes the file", async () => {
    const path = join(tempDir(), "take.mp4");
    const { asked, get } = answers(redirect("/final"), new Response("video"));
    await downloadTake("https://cdn.test/first?sig=1", path, { signal, fetch: get });
    expect(asked).toEqual(["https://cdn.test/first?sig=1", "https://cdn.test/final"]);
    expect(readFileSync(path, "utf8")).toBe("video");
  });

  it("refuses an address that is not https, also after a redirect", async () => {
    const path = join(tempDir(), "take.mp4");
    const first = answers();
    await expect(downloadTake("http://cdn.test/a", path, { signal, fetch: first.get })).rejects.toThrow("not https");
    expect(first.asked).toEqual([]);
    const second = answers(redirect("http://127.0.0.1/a"));
    await expect(downloadTake("https://cdn.test/a", path, { signal, fetch: second.get })).rejects.toThrow("not https");
    expect(second.asked).toEqual(["https://cdn.test/a"]);
  });

  it("stops at the size limit, declared or not", async () => {
    const path = join(tempDir(), "take.mp4");
    const declared = answers(new Response("x", { headers: { "content-length": "11" } }));
    await expect(downloadTake("https://cdn.test/a", path, { signal, fetch: declared.get, maxBytes: 10 })).rejects.toThrow("larger than 10 bytes");
    const silent = answers(new Response("x".repeat(11)));
    await expect(downloadTake("https://cdn.test/a", path, { signal, fetch: silent.get, maxBytes: 10 })).rejects.toThrow("larger than 10 bytes");
  });

  it("never names the address in an error: it may be signed", async () => {
    const { get } = answers(new Response(null, { status: 403 }));
    const error = await downloadTake("https://cdn.test/a?sig=secret", join(tempDir(), "take.mp4"), { signal, fetch: get }).catch((e: Error) => e);
    expect(String(error)).toContain("403");
    expect(String(error)).not.toContain("secret");
  });
});
