---
name: higgsfield
description: Generate video shots with the Higgsfield API in Frameshell (`frameshell generation create --provider higgsfield-api`). Use when the person wants a shot made by a video model and has, or wants to set up, a Higgsfield API key.
---

# Higgsfield

Paid shots from the video models of the Higgsfield API. How a generation is asked for, confirmed and resumed is in the `frameshell` skill, *Generated footage*; this page is what is particular to Higgsfield.

## Setup, by the person

1. An API key from console.higgsfield.ai, set as `HIGGSFIELD_API_KEY=<key id>:<key secret>` in the environment Frameshell starts in. Never ask the person to paste the key in the chat, and never write it to a file.
2. API balance, which is separate from the credits of a Higgsfield plan: a plan does not pay for these shots.
3. Higgsfield may train on what is sent and generated. "Exclude data from training" in the console settings turns that off; tell the person before the first upload.

## Choosing a model

`frameshell generation models` has the limits. Prices change with sales: the ask has the one of the moment. When the person has no preference, ask for the same shot with two or three models and show them the prices: an ask without a yes costs nothing.

| Need | Model |
|---|---|
| Up to 30 s in one take, many reference files, 720p | `muse-video-2` |
| Up to 45 s, 480p to 1080p, reference files | `happy-wan`; `happy-wan-prime` also makes `4k` |
| 5 to 15 s at 2K | `minimax-h3` |
| A cheap test before the final | `happy-wan` or `kling-4.5` with `--resolution 480p` |
| Start from an exact picture, and end on another | a `-frames` model: the first `--reference` is the first frame, the second the last one |

- A `-frames` model takes the shape of the picture: give one with the project's aspect.
- A 480p take and a later 1080p one are two generations, and the second is not a sharper copy of the first.

## References

- Files: `.jpg`, `.png`, `.webp`, `.gif`, `.mp4` and `.wav`. Convert anything else first.
- `muse-video-2`: name them in the prompt as `@Image1`, `@Video1`, `@Audio1`, counted by kind in the order given. Each video at least 4 s, 30 s in all.
- `happy-wan`: reference videos up to 45 s in all. `minimax-h3`: 15 s in all, and audio only next to an image or a video.
- **A reference video can raise the bill above the price of the ask.** Higgsfield prices it once uploaded; the ask says so. Say it to the person, and trim the video to the part that matters.

## Problems

- `HTTP 403`: usually no API balance.
- `HTTP 423` or `503`: the model is blocked or not ready; offer another.
- Stopped by the content filter, or failed: Higgsfield does not charge it. Change the prompt or the file, then a new ask.
- Results stay seven days at Higgsfield: `frameshell generation resume <id>` fetches one that did not arrive.
