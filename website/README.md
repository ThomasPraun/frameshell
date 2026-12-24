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
| `src/components/ByHand.astro`, `Jobs.astro`, `Starts.astro` | Landing sections: the three things to try (transcript, angles, history), the list of jobs set like film credits (each links to its docs page), and what a project can start from |
| `src/components/Showcase.astro`, `src/scripts/showcase.ts` | Hero carousel (one clip, a layer per part) and the project tree it leads into |
| `src/styles/showcase.css` | Carousel and tree styles, scoped under `.sc` |
| `public/media/podcast.mp4`, `podcast-poster.jpg` | The clip the carousel edits (AI-generated, 9.4 s) |
| `src/styles/global.css` | Design tokens: colours, fonts, section spacing |
| `public/og.png` | Picture shown when a link to the site is shared (1200 × 630) |

## Design

The page is the neutral grey of a grading room, so the pictures carry the colour. White sheets hold text to read or work on; the app and its demo sit on a full-width dark band (`.screen` in `Landing.astro`), which `Showcase.astro` fills. Headings are Special Gothic Condensed One, text is Special Gothic, and JetBrains Mono is for real code and keys only. Track colours (video, audio, subtitles, generated) mark media kinds, red only strikes cut words.

Keep out what makes a page look generated: grids of equal cards, small uppercase or monospace labels over headings, numbers on things that are not steps, entrance animations, headings that end in a period. The landing claims only what the latest release does; check new claims against `CHANGELOG.md`.

Download links use the latest GitHub release: read at build time, refreshed in the visitor's browser, so a new release shows up without a redeploy. Asset names live in `ASSETS` in `src/site.ts`; update them if the release file names change.

## Languages

English lives at `/`, `/agents/` and `/docs/`, Spanish at `/es/`, `/es/agents/` and `/es/docs/` (`pathFor(lang, page, slug)` in `src/i18n/index.ts`; `Base.astro` and `Header.astro` take the `page`). Components read their strings with `strings(Astro.currentLocale)`; client scripts read theirs (`runtime` in the dictionary) from the `#i18n` JSON that `Base.astro` embeds. `es.ts` is typed against `en.ts`, and the build fails when a list has a different number of items in each language, because the markup pairs several lists by position.

On an English page, a first visit from a browser set to Spanish redirects to its `/es/` twin. The header's language link stores the choice in `localStorage` (`lang`), which wins from then on. The clip's audio is English, so its subtitles and quotes stay in English on both pages.

Docs pages are written for the person using the app, not for the agent: what to ask, where to look in the app, with the app's own labels (`apps/desktop/src/shared/i18n/` has them in both languages). Every page exists in both languages with the same slug; the build fails when one is missing. Their facts come from `skills/frameshell/` and the CLI: recheck a page when the feature it describes changes.

Adding a language: copy `es.ts`, add the locale to `i18n` in `astro.config.mjs` and to `src/i18n/index.ts`, and add a page under `src/pages/<lang>/`.

## The carousel clip

The carousel's timings (subtitle cues, the cut, the zooms, the short) come from the clip's word-level transcript and are constants at the top of `src/scripts/showcase.ts`. Replacing the clip means re-transcribing it and updating those constants. Keep media files under 25 MB (Cloudflare Pages limit); this one is about 2 MB. Longer videos go on YouTube or Cloudflare R2, not in the repo.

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

Pull requests that touch `website/` get preview deployments automatically. `public/_headers` sets long caching for hashed assets.
