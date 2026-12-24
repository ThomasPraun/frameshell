# Frameshell website

Landing page for [frameshell.dev](https://frameshell.dev). Static [Astro](https://astro.build) site, outside the pnpm workspace: it has its own `package.json` and lockfile and never imports app code.

```sh
cd website
npm install
npm run dev      # http://localhost:4321
npm run build    # static output in website/dist/
npm run check    # type-check .astro and .ts files
```

Needs Node >= 22.22 (Astro's minimum), pinned in `.node-version`.

## Layout

| File | What |
|---|---|
| `src/components/Landing.astro` | Section order; `src/pages/index.astro` (English) and `src/pages/es/index.astro` (Spanish) both render it |
| `src/components/AgentsPage.astro` | "Connect your agent" page (`/agents/`, `/es/agents/`): install and connect each agent, desktop apps first (Claude Desktop, ChatGPT desktop app: one click in the app's Connect your AI panel), then a "For developers" group; each section's `group` in `agents.sections` says which. Its commands and config paths come from each agent's docs and Frameshell's CLI install paths; recheck both when either changes |
| `src/components/DocsPage.astro`, `src/docs.ts` | Docs section (`/docs/`, `/es/docs/`): index of cards, then one page per Markdown file with a sidebar, "On this page" and previous/next. Groups and their order are `DOC_SECTIONS` |
| `src/content/docs/<lang>/<slug>.md` | One docs page per file and language (front matter: `title`, `description`, `section`, `order`; schema in `src/content.config.ts`). Pages link each other as `../<slug>/` |
| `src/i18n/en.ts`, `src/i18n/es.ts` | Every visible string, one file per language |
| `src/components/Showcase.astro`, `src/scripts/showcase.ts` | The chat that improves one video, version by version, and the project folder it leads into |
| `src/styles/showcase.css` | Carousel and tree styles, scoped under `.sc` |
| `public/media/podcast.mp4`, `podcast-poster.jpg` | The clip the chat edits (AI-generated, 9.4 s) |
| `public/media/film-*.mp4`, `film-*.jpg` | One Frameshell export per chat step, the vertical short, the thumbnail and posters |
| `src/data/film.json` | Per step: its file, the part the chat plays and its timeline lanes; also the excerpts in the project folder |
| `src/components/Finish.astro`, `src/scripts/finish.ts` | Nine animated demos (colour, shoot, formats, music, titles, brand, voiceover, reference, hand-off). The markup is each demo's finished state; the script loops it only while on screen, never with reduced motion |
| `public/media/look-*.jpg` | The poster through each built-in look: `cubeText(gradeTable(...))` of `packages/schema/src/grade.ts` applied with ffmpeg `lut3d`. Render them again when `GRADE_LOOKS` changes |
| `public/og.png` | Picture shown when a link to the site is shared (1200 × 630) |
| `src/components/Ruler.astro` | Scroll timecode ruler (wide screens) and progress bar |
| `src/styles/global.css` | Colour tokens, shared with the app's palette |

Download links use the latest GitHub release: read at build time and refreshed in the visitor's browser. Search engines, AI assistants and visitors without JavaScript only see the build-time version, so publishing a release also redeploys the site (see [Redeploy on release](#redeploy-on-release)). Asset names live in `ASSETS` in `src/site.ts`; update them if the release file names change.

## Languages

English lives at `/`, `/agents/` and `/docs/`, Spanish at `/es/`, `/es/agents/` and `/es/docs/` (`pathFor(lang, page, slug)` in `src/i18n/index.ts`; `Base.astro` and `Header.astro` take the `page`). Components read their strings with `strings(Astro.currentLocale)`; client scripts read theirs (`runtime` in the dictionary) from the `#i18n` JSON that `Base.astro` embeds. `es.ts` is typed against `en.ts`, and the build fails when a list has a different number of items in each language, because the markup pairs several lists by position.

On an English page, a first visit from a browser set to Spanish redirects to its `/es/` twin. The header's language link stores the choice in `localStorage` (`lang`), which wins from then on. The clip's audio is English, so its subtitles and quotes stay in English on both pages.

Docs pages are written for the person using the app, not for the agent: what to ask, where to look in the app, with the app's own labels (`apps/desktop/src/shared/i18n/` has them in both languages). Every page exists in both languages with the same slug; the build fails when one is missing. Their facts come from `skills/frameshell/` and the CLI: recheck a page when the feature it describes changes.

Adding a language: copy `es.ts`, add the locale to `i18n` in `astro.config.mjs` and to `src/i18n/index.ts`, and add a page under `src/pages/<lang>/`.

## The showcase videos

Every version in the chat is a real export of a Frameshell project that lives outside this repo, one timeline per step. `src/data/film.json` is generated from those timelines, so the lanes under the video are the real ones. After changing the edit, export again, encode for the web (H.264, 1600 px wide, faststart) and regenerate `film.json`; the requests and replies are `showcase.steps` in `src/i18n/`, one per step. Keep media files under 25 MB (Cloudflare Pages limit); these are about 3 MB or less. Longer videos go on YouTube or Cloudflare R2, not in the repo.

## Deploy: Cloudflare Pages

Live at [frameshell.pages.dev](https://frameshell.pages.dev). The project is a Pages project (Workers & Pages, Create application, "Looking to deploy Pages?"), connected to `ThomasPraun/frameshell`:

| Setting | Value |
|---|---|
| Production branch | `main` |
| Framework preset | Astro |
| Root directory | `website` |
| Build command | `npm ci && npm run build` |
| Build output directory | `dist` |
| Variable `SKIP_DEPENDENCY_INSTALL` | `1` |
| Variable `NODE_VERSION` | `22.22.0` (same as `.node-version`) |
| Build watch paths (Settings, Builds) | include `website/*` (one `*` also matches subfolders) |

Why the build command installs on its own: Cloudflare sees the repo's pnpm workspace and would run `pnpm install` for the whole monorepo (Electron, node-pty), which never installs this site's dependencies because `website/` is outside the workspace. `SKIP_DEPENDENCY_INSTALL` turns that step off and `npm ci` installs from this folder's lockfile.

Custom domain: Custom domains, add `frameshell.dev` (and `www.frameshell.dev` redirecting to it). With the domain's DNS on Cloudflare the records are created for you.

### Redeploy on release

A push that touches `website/` builds the site, but the release is published after that, so the build still reads the previous version. `.github/workflows/website-redeploy.yml` calls a Pages deploy hook when a `v*` release is published. Set it up once:

1. Cloudflare, the Pages project, Settings, Builds, Deploy hooks: add one named `github-release` for branch `main` and copy its URL.
2. `gh secret set CLOUDFLARE_PAGES_DEPLOY_HOOK -R ThomasPraun/frameshell` and paste the URL. Treat it as a password: anyone who has it can start builds.
3. Actions, Website redeploy, Run workflow: a new production deployment must appear in Cloudflare.

Without the secret the workflow fails, and says so.

Pull requests that touch `website/` get preview deployments automatically. `public/_headers` sets long caching for hashed assets.
