import { z } from "zod";
import { GENERATION_NAME, GenerationReferenceKindSchema } from "@frameshell/schema";
import { CwdParam, JobSchema, type MethodSpec } from "./shared.js";

const CostSchema = z.object({
  amount: z.number().describe("Price in `currency`; 0 = free."),
  currency: z.string().describe("ISO 4217 code, or the service's own unit such as `credits`; never converted."),
});

/** One generated take: finished (`generations.json`) or still open on this machine. */
const GenerationTakeSchema = z.object({
  id: z.string().nullable().describe("Id of a generation that is not finished, for `generation.resume`; null once `state` is `done`."),
  asset: z.string().describe("Project-relative file of the take, e.g. `assets/generated/opening/take-1.mp4`; it exists once `state` is `done`."),
  state: z
    .enum(["queued", "submitting", "submitted", "unknown", "failed", "canceled", "done"])
    .describe(
      "`queued`: confirmed, not sent yet. `submitting`: being sent. `submitted`: the service has it (it may be charged even if you stop waiting). " +
        "`unknown`: the service never answered, so it may or may not be running: check the account before asking again. " +
        "`failed`, `canceled`: over, with no take. `done`: the file was written.",
    ),
  provider: z.string(),
  model: z.string(),
  prompt: z.string(),
  duration: z.number().describe("Seconds asked for."),
  aspect: z.string().nullable(),
  resolution: z.string().nullable(),
  references: z.array(z.object({ kind: GenerationReferenceKindSchema, path: z.string().describe("Project-relative.") })),
  cost: CostSchema.nullable().describe("Estimate the person confirmed; null when the provider gave none."),
  requestId: z.string().nullable().describe("The service's id of the request; null before it answered."),
  createdAt: z.string().describe("ISO 8601 time the person confirmed it."),
  error: z.string().nullable().describe("What went wrong, or why it is not finished; null otherwise."),
  job: z.string().nullable().describe("Queued or running `generate` job on it; null otherwise."),
});

/** Daemon methods: shots made by a video model (ADR 0054). */
export const generationMethods = {
  "generation.models": {
    description:
      "Video generation providers this project can use (built in or from its plugins) and the models of each, with their limits: " +
      "length in seconds, aspects, resolutions and how many reference files of each kind they take. Read it before `generation.create`. " +
      "Prices are not here because they change: `generation.create` without `yes` asks the service and reports the price. " +
      "`providers` is empty when no plugin provides one. A provider that cannot list its models has an `error` instead.",
    params: z.strictObject({ cwd: CwdParam }),
    result: z.object({
      providers: z.array(
        z.object({
          id: z.string().describe("For `provider` of `generation.create`."),
          notice: z.string().nullable().describe("What the person must know before confirming, e.g. that the service may train on what is sent."),
          error: z.string().nullable().describe("Why the models could not be listed; null otherwise."),
          models: z.array(
            z.object({
              id: z.string(),
              label: z.string().nullable(),
              duration: z.object({ min: z.number(), max: z.number(), default: z.number() }).describe("Seconds."),
              aspects: z.array(z.string()).describe("The first is the default; empty: the model decides."),
              resolutions: z.array(z.string()).describe("The first is the default; empty: the model decides."),
              references: z.object({ image: z.int(), video: z.int(), audio: z.int() }).describe("Most reference files of each kind."),
              maxPrompt: z.int().nullable().describe("Longest prompt, characters; null when not stated."),
            }),
          ),
        }),
      ),
    }),
  },
  "generation.create": {
    mutating: true,
    description:
      "Generate one shot with a video model and import it as `assets/generated/<name>/take-<n>.mp4`. **It always asks the person first**, free or " +
      "not: the first call sends nothing and fails with ConfirmationRequired, whose data has the model, length, price, every file that would be " +
      "uploaded and a `confirmation` token. Show that to the person, and only after they agree call again with the same params plus `yes` and that " +
      "`confirmation`. If the price or a file changed meanwhile it fails with ConfirmationStale and a new ask. Never confirm for the person. " +
      "Returns at once with a `generate` job: follow it with `job.list`; the take is ready when it is `done`. The job survives a daemon restart. " +
      "The same request twice is two takes and two charges: models do not repeat themselves. Takes are never overwritten, and `generations.json` " +
      "records how each was made. Get the storyboard approved before a paid run, and write the prompt with times, camera, positions and exact " +
      "lines. Fails with InvalidParams (a limit of the model), GenerationProviderNotFound, GenerationFailed (the service refused the estimate), " +
      "AssetNotFound or OutsideProject (a reference).",
    params: z.strictObject({
      cwd: CwdParam,
      name: z.string().regex(GENERATION_NAME, "lowercase letters, digits and `-`, up to 64").describe("Shot name, the folder of its takes: lowercase letters, digits and `-`, e.g. `opening`."),
      prompt: z.string().trim().min(1).describe("What the shot shows. Reference files are named in the way the model documents, in the order of `references`."),
      provider: z.string().min(1).optional().describe("Provider id from `generation.models`. Needed when there is more than one."),
      model: z.string().min(1).optional().describe("Model id of the provider. Default: its first."),
      duration: z.number().positive().optional().describe("Seconds. Default: the model's."),
      aspect: z.string().min(1).optional().describe("One of the model's aspects, e.g. `16:9`. Default: its first."),
      resolution: z.string().min(1).optional().describe("One of the model's resolutions, e.g. `720p`. Default: its first."),
      references: z
        .array(z.string().min(1))
        .default([])
        .describe("Image, video or audio files of the project to send along, absolute or project-relative. They leave this computer."),
      yes: z.boolean().default(false).describe("The person confirmed this exact ask. Needs `confirmation`."),
      confirmation: z.string().min(1).optional().describe("Token of the ask the person saw (`data.confirmation` of the refusal)."),
    }),
    result: z.object({
      dir: z.string().describe("Project root."),
      take: GenerationTakeSchema,
      job: JobSchema,
    }),
  },
  "generation.list": {
    description:
      "Generated takes of the project: finished ones from `generations.json` (prompt, model, references, price), so a variation can start from what " +
      "was asked, and the ones of this machine that are not finished, with their state. Finished first, then open ones, oldest first.",
    params: z.strictObject({ cwd: CwdParam }),
    result: z.object({ dir: z.string().describe("Project root."), takes: z.array(GenerationTakeSchema) }),
  },
  "generation.resume": {
    mutating: true,
    description:
      "Go on waiting for a `submitted` generation whose job stopped (a lost connection, a failed download, a cancel the service did not accept). It " +
      "asks the service about the same request, so it charges nothing new. An `unknown` one is sent again only when the service promises not to charge " +
      "twice and it is recent; otherwise it fails with InvalidOperation. Open generations also resume by themselves when the project opens.",
    params: z.strictObject({ cwd: CwdParam, id: z.string().min(1).describe("`id` from `generation.list`.") }),
    result: z.object({ dir: z.string().describe("Project root."), take: GenerationTakeSchema, job: JobSchema }),
  },
} as const satisfies Record<string, MethodSpec>;
