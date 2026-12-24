# Generated footage

Shots made by a video model, kept as project media with a record of how each was made (ADR 0054). Frameshell ships no model: a generation provider (a plugin) talks to the service; `frameshell plugin catalog` lists the official one (Higgsfield, paid per shot). Offer it as an option, never as the plan: what the person's own footage, `hyperframes` or a still can do costs nothing.

## Before anything is generated

1. **Storyboard first.** The person approves the storyboard ([motion-films.md](motion-films.md)) before the first paid shot. Say how many shots would be generated and what each costs.
2. `frameshell generation models` lists the providers, their models and limits (length, aspects, resolutions, reference files). Prices are not listed because they change: the ask below has the real one.
3. **Never confirm for the person.** Every generation asks, free or not.

## Ask, then generate

```sh
frameshell generation create opening --prompt-file prompts/opening.txt --duration 8 --aspect 16:9 --reference assets/hero.png
```

It sends nothing and fails with `ConfirmationRequired`: model, length, price, every file that would leave the computer, and the provider's notice (for example that it may train on what is sent). "Or more" after the price means the bill can be higher, with the reason: say it too. Show all of it to the person. Once they agree, run the command the refusal prints: the same one with `--yes --confirmation <token>`. If the price or a file changed meanwhile it fails with `ConfirmationStale`: show the new ask.

A yes is for one take. Another try, a variation or a longer shot is a new ask.

- MCP: `generation_create` with the same params, then again with `yes` and `confirmation`; follow the job with `job_list`.
- The take lands in `assets/generated/<name>/take-<n>.mp4`, imported and ready for `clip add`. Takes are never overwritten; the same request twice gives two different takes and two charges.
- `frameshell generation list` shows finished takes with prompt, model and price, and open ones with their state. Start a variation from the prompt recorded there.

## Write the prompt in numbers

A model fills in what the prompt leaves open. Say: length and what happens at each second, lens and camera move with its speed, where each subject is in the frame and which way it faces, light direction and colour, the exact line anyone says, and what must not appear. Name reference files the way the model documents, in the order given. Take the numbers from the storyboard, `style.json` and, for a reference film, `frameshell analyze`.

## When it does not finish

| State | Meaning | Do |
|---|---|---|
| `submitted` without a job | The service has it, waiting stopped (connection, failed download, a cancel it did not accept). | `frameshell generation resume <id>`: charges nothing new. |
| `unknown` | The service never answered. It may be running and charged. | Tell the person to check their account. Never ask for the shot again before they did. |
| `failed` | Refused or failed; `error` says why. | Fix the cause, then a new ask. |

`frameshell job cancel <id>` stops a generation where the service can; otherwise it may still be charged, and the state says so.

Look at every take with `frameshell review --file` before placing it: hands, text, faces and continuity with the shots around it. A take from a service is third-party material: ask the person which terms apply before recording it with `credits set` ([credits.md](credits.md)).
