import type { Readable, Writable } from "node:stream";
import { StdioServerTransport, serveStdio as serveEras } from "@modelcontextprotocol/server/stdio";
import { type McpServerOptions, createMcpServer } from "./server.js";
import { loadWorkSkills } from "./work-skills.js";

/** Options for {@link serveStdio}. */
export interface ServeStdioOptions extends Omit<McpServerOptions, "era" | "skills"> {
  /** MCP messages from the client. Default `process.stdin`. */
  stdin?: Readable;
  /** MCP messages to the client; nothing else may be written here. Default `process.stdout`. */
  stdout?: Writable;
}

/** The stdio transport, telling when it closed: the client went away or the server shut down. */
class ClosingTransport extends StdioServerTransport {
  #markClosed!: () => void;
  /** Resolves once closed. */
  readonly closed = new Promise<void>((resolve) => (this.#markClosed = resolve));

  override async close(): Promise<void> {
    await super.close();
    this.#markClosed();
  }
}

/**
 * Serve MCP over stdio until the client goes away (stdin ends), then drop the
 * daemon connection. The client's first message picks the protocol: 2026-07-28,
 * or the `initialize` handshake of earlier revisions. Resolves once shut down.
 */
export async function serveStdio(options: ServeStdioOptions): Promise<void> {
  const log = (error: Error) => void process.stderr.write(`frameshell mcp: ${error.message}\n`);
  const transport = new ClosingTransport(options.stdin ?? process.stdin, options.stdout ?? process.stdout);
  // A malformed skill costs the skills, not the server: the tools and the `frameshell://skill` resources still work.
  const skills = options.skill
    ? await loadWorkSkills(options.skill).catch((error: Error) => {
        log(error);
        return null;
      })
    : null;
  if (options.channel) {
    // Claude Code takes channel events only from a server of the earlier protocol, so this one speaks nothing newer.
    await createMcpServer({ ...options, skills, era: "legacy" }).connect(transport);
  } else {
    serveEras(({ era }) => createMcpServer({ ...options, skills, era }), { transport, onerror: log });
  }
  await transport.closed;
}
