/**
 * `@frameshell/higgsfield`: shots made by the video models of Higgsfield (ADR 0054). Uses only the public plugin API;
 * the person's key comes from the `HIGGSFIELD_API_KEY` environment variable and nowhere else.
 */
import type { PluginApi } from "@frameshell/plugin-api";
import { createHiggsfieldApiProvider } from "./provider.js";

export { BASE_URL_VARIABLE, DEFAULT_BASE_URL, type HiggsfieldApiOptions, KEY_VARIABLE, NOTICE, PROVIDER_ID, createHiggsfieldApiProvider } from "./provider.js";
export { MODELS, MODELS_CHECKED, MODELS_SOURCE, type HiggsfieldModel } from "./models.js";

/** Plugin entry point: registers the `higgsfield-api` generation provider. */
export function activate(api: PluginApi): void {
  api.registerGenerationProvider(createHiggsfieldApiProvider());
}
