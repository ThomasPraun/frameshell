import type { GenerationModel } from "@frameshell/plugin-api";

/** Where {@link MODELS} comes from; each model has a page there with its limits. */
export const MODELS_SOURCE = "https://docs.higgsfield.ai/docs/models/video-generation.md";

/** Day the limits were checked against {@link MODELS_SOURCE}. */
export const MODELS_CHECKED = "2026-12-24";

/** One model of the API with the endpoints that make it. It holds no price: `/estimate` gives the one of the day. */
export interface HiggsfieldModel extends GenerationModel {
  /** Endpoint for a prompt alone. Every price is asked here, because it needs no uploaded file. */
  text: string;
  /**
   * How reference files are sent. `list`: in order, as `image_urls`, `video_urls` and `audio_urls`.
   * `frames`: the first image is the first frame, the second (optional) the last one.
   */
  media?: { endpoint: string; as: "list" | "frames" };
  /** Why the bill is higher than the estimate when a video is sent, when the documentation says how. */
  videoBilling?: string;
}

const ASPECTS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] as const;
const FRAMES = { image: 2 } as const;

const wan = (id: string, label: string, resolutions: readonly string[], maxPrompt: number, videoBilling: string): HiggsfieldModel[] => {
  const limits = { duration: { min: 2, max: 45, default: 5 }, resolutions, maxPrompt, text: `alibaba/${id}/text-to-video` };
  return [
    { id, label, ...limits, aspects: ASPECTS, references: { image: 50, video: 10, audio: 10 }, media: { endpoint: `alibaba/${id}/reference-to-video`, as: "list" }, videoBilling },
    { id: `${id}-frames`, label: `${label}, from a first frame (and a last one)`, ...limits, aspects: [], references: FRAMES, media: { endpoint: `alibaba/${id}/image-to-video`, as: "frames" } },
  ];
};

/**
 * The models on offer; the first is the default. A `-frames` entry starts from a picture, whose shape the video takes,
 * so it lists no aspects.
 */
export const MODELS: readonly HiggsfieldModel[] = [
  {
    id: "muse-video-2",
    label: "Muse Video 2.0",
    duration: { min: 4, max: 30, default: 10 },
    aspects: ASPECTS,
    resolutions: ["720p"],
    references: { image: 20, video: 5, audio: 5 },
    maxPrompt: 32_000,
    text: "meta/muse-video-2.0/text-to-video",
    media: { endpoint: "meta/muse-video-2.0/reference-to-video", as: "list" },
    videoBilling: "Muse Video 2.0 has a higher rate per second when a video is sent",
  },
  ...wan("happy-wan", "Happy Wan", ["1080p", "720p", "480p"], 25_000, "every second of reference video is billed like a second of the shot"),
  // 4K takes shorter prompts than the rest, and a model has one limit.
  ...wan("happy-wan-prime", "Happy Wan Prime", ["1080p", "720p", "480p", "4k"], 20_000, "every second of reference video is billed too, at its own rate"),
  {
    id: "minimax-h3",
    label: "MiniMax H3",
    duration: { min: 5, max: 15, default: 5 },
    aspects: ASPECTS,
    resolutions: ["2K"],
    references: { image: 9, video: 3, audio: 3 },
    maxPrompt: 7_000,
    text: "minimax/h3/text-to-video",
    media: { endpoint: "minimax/h3/reference-to-video", as: "list" },
  },
  {
    id: "minimax-h3-frames",
    label: "MiniMax H3, from a first frame (and a last one)",
    duration: { min: 5, max: 15, default: 5 },
    aspects: [],
    resolutions: ["2K"],
    references: FRAMES,
    maxPrompt: 7_000,
    text: "minimax/h3/text-to-video",
    media: { endpoint: "minimax/h3/image-to-video", as: "frames" },
  },
  {
    id: "kling-4.5",
    label: "Kling 4.5 Preview (480p is its cheap draft)",
    duration: { min: 3, max: 45, default: 10 },
    aspects: ASPECTS,
    resolutions: ["1080p", "480p"],
    references: {},
    maxPrompt: 52_000,
    text: "kling-video/v4.5-preview/text-to-video",
  },
  {
    id: "kling-4.5-frames",
    label: "Kling 4.5 Preview, from a first frame (and a last one)",
    duration: { min: 3, max: 45, default: 10 },
    aspects: [],
    resolutions: ["1080p", "480p"],
    references: FRAMES,
    maxPrompt: 52_000,
    text: "kling-video/v4.5-preview/text-to-video",
    media: { endpoint: "kling-video/v4.5-preview/image-to-video", as: "frames" },
  },
  {
    id: "seedance-2.5",
    label: "Seedance 2.5",
    duration: { min: 4, max: 30, default: 5 },
    aspects: ASPECTS,
    resolutions: ["720p", "1080p", "480p"],
    references: { image: 30, video: 10, audio: 10 },
    text: "bytedance/seedance-2.5/text-to-video",
    media: { endpoint: "bytedance/seedance-2.5/reference-to-video", as: "list" },
  },
  {
    id: "seedance-2.5-frames",
    label: "Seedance 2.5, from a first frame (and a last one)",
    duration: { min: 4, max: 30, default: 5 },
    aspects: [],
    resolutions: ["720p", "1080p", "480p"],
    references: FRAMES,
    text: "bytedance/seedance-2.5/text-to-video",
    media: { endpoint: "bytedance/seedance-2.5/image-to-video", as: "frames" },
  },
];
