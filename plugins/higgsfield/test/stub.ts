import { type IncomingMessage, createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** One request the stub got. */
export interface Seen {
  method: string;
  path: string;
  headers: IncomingMessage["headers"];
  body: Buffer;
}

/** Answer of the stub: status, JSON body and headers. */
export type Answer = [status: number, body?: unknown, headers?: Record<string, string>];

/** Local server speaking as much of the Higgsfield API as a test scripts. The real API is never called. */
export async function startStub(answer: (seen: Seen, base: string) => Answer) {
  const requests: Seen[] = [];
  let base = "";
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const seen = { method: req.method!, path: req.url!, headers: req.headers, body: Buffer.concat(chunks) };
      requests.push(seen);
      const [status, body, headers] = answer(seen, base);
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, requests, stop: () => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve()))) };
}
