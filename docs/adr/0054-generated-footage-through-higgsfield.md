---
status: accepted
---

# Generated footage: a generation provider contract, with Higgsfield as the first plugin

The owner wants shots made by a video model inside a Frameshell project, starting with Higgsfield (2026-12-24). Today an agent can call a generator with its own tools and import the file; the prompt, model, price and references are lost, and nothing asks the person before money is spent. This changes SPEC decision 10, which said video stays an asset the agent produces because services "change too fast to own", and adds an official plugin to the scope row of SPEC §13. The owner accepted both on 2026-12-24, with the API connection first.

## Context

Read on 2026-12-24 from public pages. No account was used and nothing was generated.

**Repository**

- Paid providers already have a shape: `free` / `estimate`, `ConfirmationRequired` with a `confirmation` token, `ConfirmationStale`, `scrub` on network text (ADR 0034, ADR 0046), and a key field backed by the OS keychain (ADR 0050).
- Clip adapters (`registerClipType`) render reproducible clips into a cache that `gc` may empty. Generated footage is neither reproducible nor free.
- The media watcher ingests every file under `assets/`, which is why `credits.json` lives at the project root (ADR 0026).

**Higgsfield API** ([docs](https://docs.higgsfield.ai/docs/llms.txt))

- Key pair in one header, prepaid USD balance separate from plan credits. `POST /estimate/<endpoint>` returns the price in USD for the account.
- Jobs are asynchronous: submit, then poll `status_url`. An `Idempotency-Key` makes a repeated submit return the first request without charging again. Failed and moderated requests are not charged.
- Results are deleted 7 days after the request finishes.
- `meta/muse-video-2.0`: text, reference, edit and extend modes, 4 to 30 s, 720p only. Reference mode takes up to 20 images, 5 videos and 5 audio files, each clip at least 4 s and 30 s in all. No first-frame or last-frame field.
- Other models in the documented API: MiniMax H3 (reference mode takes up to 3 videos), Happy Wan and Happy Wan Prime (reference, edit and extend modes), Kling 4.5 Preview (text or first frame, with a 480p draft), Seedance 2.5. MAGI-2, PixVerse V7, MiniMax H3 Lite and Highspeed, and Seedance 2.6 Flash are on the [API price page](https://higgsfield.ai/higgsfield-api) but no page for them was found in the API docs, so they are not offered. Prices there change with sales.
- Inputs and outputs may train Higgsfield's models unless the account turns that off ([setting](https://docs.higgsfield.ai/docs/enterprise/model-training.md)).

**Higgsfield CLI** ([`@higgsfield/cli`](https://github.com/higgsfield-ai/cli) 1.2.5, MIT)

- Signs in through the browser and spends plan credits. Has `--json`, `generate create`, `generate cost`, `generate get`, `generate wait` and `account` (credit balance).
- Its published model list does not name Muse Video 2; Seedance 2.5, Kling 3.0 and Veo 3.1 are there. The live list (`higgsfield model list`) needs an account.
- Unlimited plans do not cover MCP or CLI use: those always spend credits ([help](https://higgsfield.ai/creator-hub/help-center/integrations/what-is-higgsfield-mcp)).

## Decision

1. **Core owns the pipeline, plugins own the service.** Core does the consent, job, download, record and import. A new `GenerationProvider` contract (`contributes.generationProviders`, `registerGenerationProvider`) lists models with their limits, estimates, submits, reports status and gives the result. Models and their limits are data the provider reports, so a cheaper or better one is an entry, not a change here; a price is always asked of the service and never a constant. The next service is another plugin of the same shape.
2. **One plugin, `@frameshell/higgsfield`, two providers.** `higgsfield` uses the person's plan through the CLI; `higgsfield-api` uses an API key. They share prompts and records, not models or prices: each reports its own.
3. **The CLI is the person's install.** Frameshell finds it, says how to install it and how to sign in, and never bundles it or reads its token. On Windows the npm shim is a `.cmd`, which cannot be run without a shell; the plugin must run the real program behind it.
4. **The API key** is `HIGGSFIELD_API_KEY` (`id:secret`), from the environment or the Plugins view, by the rules of ADR 0050. `credentials.provide` gains the name together with the field, in slice 5; until then the key comes from the environment.
5. **Every generation asks first, agents included.** The refusal names the model, length, cost, and **each file that would be uploaded**, and says that Higgsfield may train on it unless the account opted out. An unknown cost counts as paid. The cost is in USD or in plan credits, never converted. The API prices a reference file only once it is uploaded, and nothing is uploaded before the yes: the ask shows the price without references and, when a video is among them, that the bill can be higher and why. A yes carries the token of the exact ask, free generations ask too, and no consent is stored.
6. **A paid job survives a restart.** The idempotency key is written before the submit and the request id right after it, so a daemon that stops resumes the job instead of paying twice. Open generations are kept in the user's data directory, not in the project: a project folder from someone else must not be able to start a paid request. Nothing is sent by itself more than an hour after the yes. The CLI has no documented idempotency key: when its submit ends without an answer, the job is reported as unknown and never sent again by itself.
7. **Takes are project media.** `assets/generated/<name>/take-<n>.mp4`, never overwritten, never touched by `gc`. The file is downloaded as soon as it is ready, over HTTPS with a size limit, and probed before import.
8. **A root ledger, `generations.json`**, holds per take: provider, model, prompt, settings, hashes of the references, request id, cost, date and content hash. The person can see how a shot was made and ask for a variation. It holds no key and no signed URL.
9. **The same request twice is two takes.** Models are not deterministic, so there is no cache: a new generation is always asked for on purpose.
10. **Prompts say things in numbers.** The skill teaches a shot description with times, camera, positions and exact lines, taken from the storyboard and `analyze`. A storyboard OK comes before any paid run, as the skill already requires.
11. **An animatic may be a reference video.** The tutorial that started this advises against uploading it; the API accepts it, at a higher list price for Muse Video 2 ($0.16 instead of $0.08 per second). Slice 4 compares both on one real shot before the skill recommends either.
12. **Affiliate link, disclosed.** One constant holds the owner's link, with "Frameshell earns a commission" beside it wherever it shows. Only subscriptions pay, not the API, so the two connections are listed with their real costs and neither is preselected because it pays. The link goes on the website and docs first; in the app only after Higgsfield confirms in writing that an app may carry it.

## Considered options

- **Only the agent's own MCP connection.** No code, and it works today. Rejected as the whole answer: Frameshell could not ask before spending, keep the record or serve the app. It stays possible.
- **API only.** Exact USD estimates and safe retries, but a second balance for people who already pay for a plan.
- **CLI only.** Uses the plan, but Muse Video 2 is not in its published list and a lost submit cannot be retried safely.
- **A clip adapter.** Rejected: its renders are a disposable cache, and a paid take is not.

## Slices

1. Contract, ledger, job and consent in core, with a stand-in provider that costs nothing; CLI and MCP.
2. `higgsfield-api` with text and reference modes of Muse Video 2 and the cheaper models of the documented API, against a stub server.
3. `higgsfield` through the CLI, against a stub program.
4. One real shot with each connection, with the owner's account and an agreed budget. Skill page.
5. App: generate and take picker, cost box, Plugins view setup.
6. Extend and edit modes; images for characters and places.

## Open question for the owner

What budget for slice 4? At list prices one 30 s take of Muse Video 2 is $2.40, or $4.80 with a reference video.

## To verify before the slice that needs it

- With an account: whether the CLI offers Muse Video 2, what its JSON looks like, and whether `generate cost` covers every model.
- Whether MAGI-2, the cheapest listed model that takes a reference video at 1080p, can be used through the API without an Enterprise plan, and how it is documented.
- What `/estimate` answers for the endpoints with references, and whether it can price a reference video from its length alone, so the ask can show the full amount.
- Whether the promotional price shown on the model page is what `/estimate` returns.
- How `credits.json` should describe a generated take: Higgsfield claims no ownership of outputs, but the model makers' own terms also apply.
