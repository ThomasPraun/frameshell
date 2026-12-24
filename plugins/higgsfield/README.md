# @frameshell/higgsfield

Official [Frameshell](https://github.com/ThomasPraun/frameshell) video generation provider (ADR 0054): shots made by the video models of the [Higgsfield API](https://docs.higgsfield.ai), paid by **your own Higgsfield account**.

```sh
frameshell plugin install @frameshell/higgsfield
export HIGGSFIELD_API_KEY=...        # <key id>:<key secret>, see "The key" below
frameshell generation models
frameshell generation create opening --prompt "A slow push in on a lantern in the snow" --duration 8
```

A project's plugins load only after you trust the project. Usage for agents: [`skills/higgsfield/SKILL.md`](skills/higgsfield/SKILL.md).

## What it costs, and what leaves your machine

- **Every shot asks first**, with the price Higgsfield gives for your account at that moment and each file that would be uploaded. Nothing is sent before your yes, except the prompt and settings, which the price is asked with.
- The price is for the shot without reference videos: Higgsfield prices those once uploaded, so the bill can be higher. The ask says so.
- It is paid from the **API balance**, not from the credits of a Higgsfield plan.
- Higgsfield may train its models on what you send and generate, unless you turn on "Exclude data from training" in the settings of [its console](https://console.higgsfield.ai).
- Higgsfield deletes files seven days after a request finishes. Frameshell downloads the take as soon as it is ready.

## The key

Create it in the [console](https://console.higgsfield.ai) and set `HIGGSFIELD_API_KEY` to `<key id>:<key secret>` in the environment Frameshell starts in. The plugin reads it on each call and sends it only to the API: never to storage, a file, a log or an error message.

## Models

Muse Video 2.0, Happy Wan, Happy Wan Prime, MiniMax H3, Kling 4.5 Preview and Seedance 2.5, from a prompt, reference files or a first and last frame. The list with its limits is [`src/models.ts`](https://github.com/ThomasPraun/frameshell/blob/main/plugins/higgsfield/src/models.ts). Editing or extending a video is not supported yet.

`FRAMESHELL_HIGGSFIELD_BASE_URL` points the plugin at another server with the same API, for tests.
