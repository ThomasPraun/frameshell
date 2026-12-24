# Generated footage (ADR 0054)

- Files: `service.ts` (ask, run, land, ledger), `open-store.ts` (open generations), `download.ts`, `stand-in.ts`. Contract `GenerationProvider` + `contributes.generationProviders` in `packages/plugin-api/src/index.ts`; ledger model `packages/schema/src/generations.ts`; wire `packages/protocol/src/methods/generation.ts`; CLI `packages/cli/src/generation-commands.ts`.
- Every generation asks, free ones too. `yes` without `confirmation` token asks again. Never store consent.
- Open generations live in `dataDir/generations/`, never in project folder: what is there gets sent and paid without asking. Project from someone else must not bring its own.
- Save state before each step that can charge. Submit repeated only with same key, only when provider says `idempotentSubmit`, only within `SEND_WITHIN_MS` of the yes. Else state `unknown`, never resend.
- Submit gets daemon stop signal, never job signal: cancel mid-submit loses outcome.
- Take lands under hidden name first, then rename. Never overwrite: next free number.
- `generations.json` at root, not under `assets/` (watcher ingests all there). No key, no service address, in ledger or errors.
- Prices from provider `estimate`, never a constant. Bill can be higher: `mayExceed`, shown in ask, part of token. Units never converted.
- Stand-in `FRAMESHELL_GENERATION_STAND_IN=1`. Tests: fake service in memory, never real API.
