import { join } from "node:path";
import type { GenerationProvider } from "@frameshell/plugin-api";
import { runTool } from "../media/ffmpeg.js";

/** Id of {@link standInGenerationProvider}. */
export const STAND_IN_GENERATION_PROVIDER = "stand-in";

const SIZES: Readonly<Record<string, string>> = { "16:9": "320x180", "9:16": "180x320" };

/**
 * Generation provider for tests (`FRAMESHELL_GENERATION_STAND_IN=1` in `frameshelld`): free, no service, sends
 * nothing. The take is ffmpeg's test pattern at the length and aspect asked for. Its request id holds the request, so
 * it can be finished after a restart.
 */
export function standInGenerationProvider(): GenerationProvider {
  return {
    id: STAND_IN_GENERATION_PROVIDER,
    notice: "Stand-in for tests: nothing leaves this computer.",
    idempotentSubmit: true,
    models: () => [
      { id: "test-pattern", label: "Test pattern", duration: { min: 1, max: 30, default: 2 }, aspects: Object.keys(SIZES), resolutions: [], references: { image: 4, video: 2, audio: 1 } },
    ],
    estimate: () => ({ cost: 0, currency: "USD" }),
    submit: async (request) => ({ requestId: `${request.duration}/${request.aspect}` }),
    async status(requestId, context) {
      const [duration, aspect] = requestId.split("/");
      const file = join(context.outDir, "take.mp4");
      const source = `testsrc=size=${SIZES[aspect ?? ""] ?? SIZES["16:9"]}:rate=30:duration=${Number(duration)}`;
      await runTool(await context.ensureBinary("ffmpeg"), ["-y", "-v", "error", "-f", "lavfi", "-i", source, "-c:v", "libx264", "-pix_fmt", "yuv420p", file], { signal: context.signal });
      return { state: "done", file };
    },
  };
}
