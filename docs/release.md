# Releasing Frameshell

The desktop app ships as a macOS DMG (arm64 and x64), a Linux AppImage and `.deb` (x64), and a Windows beta installer (NSIS, x64), signed through SignPath Foundation once it is set up (SPEC §4, decision 16, ADR 0051). `.github/workflows/release.yml` builds them with electron-builder (`apps/desktop/electron-builder.yml`) through `apps/desktop/scripts/release/package.mjs`.

## What the pipeline does

| Trigger | Builds and smoke-tests | Signs macOS and Windows | Publishes |
|---|---|---|---|
| Push of a tag `v<major>.<minor>.<patch>[-pre]` | yes | if the secrets exist | a **draft** GitHub release with the installers, the update files (see [Updates](#updates)) and `SHA256SUMS.txt` |
| Actions → Release → Run workflow (`workflow_dispatch`) | yes | if the secrets exist | nothing: installers are workflow artifacts (14 days) |
| Pull request that touches packaging files | yes | never (no secrets on PRs) | nothing |
| **Publish** of that draft release (by hand) | no | no | the official plugins to npm (see [npm plugins](#npm-plugins)), and a rebuild of frameshell.dev (`website-redeploy.yml`, see `website/README.md`) |

Each OS job:

1. `pnpm build`, then `package.mjs`. It stamps the version from the tag into the app (`0.0.0-ci.<run>` for untagged runs), picks the signing mode, writes a line about it to the job summary, and calls electron-builder with `--publish never`. electron-builder never publishes on its own.
2. Runs the Playwright smoke suite (`apps/desktop/e2e`) against the **packaged** app (`FRAMESHELL_E2E_APP`). The suite runs `frameshell status` in the integrated terminal, so it fails if the bundled CLI or daemon is broken.
3. On macOS, when notarized: `stapler validate` and `spctl --assess` on each app.
4. On Windows, when SignPath is set up, between packaging and the smoke test: sign the app, build the installer from it, sign the installer, and check both signatures (see [Windows signing](#windows-signing-signpath)).

The draft release's notes start with one installer per OS (`apps/desktop/scripts/release/downloads.mjs`), then the generated list of changes. The draft release is published by hand after review. A tag with a `-` (for example `v0.1.0-beta.1`) is marked as a prerelease.

Before drafting, the publish job checks the ffmpeg mirror: the GitHub release named in the manifest must exist, and its `SHA256SUMS.txt` must match every pinned archive and source. The app release itself attaches no ffmpeg binary. The mirror is its own release, published by `.github/workflows/binaries-mirror.yml` together with the corresponding source, a written offer and the licence (see `docs/binaries.md`, "Mirror and licence obligations"). If the check fails, run **Actions → Binary mirror → Run workflow** on `main`, then re-run the release.

### Bundled CLI and daemon

`@frameshell/cli` and `@frameshell/core` are dependencies of the app, so they ship inside `app.asar`. At startup the app writes a `frameshell` shim into `<userData>/bin` that runs the CLI with the app's own executable in Node mode (`ELECTRON_RUN_AS_NODE`). Integrated terminals put that directory first on `PATH`. The daemon is started the same way, from a short-lived utility process (`out/main/daemon-spawner.js`) so it holds none of the app's stdio handles (#112). The app does not install `frameshell` system-wide.

Keep Electron's `RunAsNode` fuse enabled. Turning it off breaks the CLI in the terminal and daemon auto-start.

## Updates

The app checks GitHub Releases for a newer version 10 s after start and then daily (#193; `apps/desktop/src/main/updater.ts`, pure parts in `update-check.ts`). Only **published** releases count: a draft is invisible, and a prerelease is never offered to a release build.

| Build | What the user sees |
|---|---|
| macOS (notarized) | electron-updater downloads the zip in the background, then a banner "Restart to Update". The update is also installed on the next quit. |
| Linux AppImage | Same as macOS, installed only through "Restart to Update". |
| Windows, Linux `.deb` | A banner "Frameshell X is available." with a link to the release page. Installing is by hand. |
| Windows, from the Microsoft Store | No check: the Store updates it. |
| Dev, e2e, CI and local packages (`0.0.0-*`) | No check. `FRAMESHELL_UPDATE_CHECK=1` forces one (an unpackaged build only shows the banner), `=0` turns it off. |

When downloading or installing fails (an unsigned macOS build, the app run from the DMG or another read-only volume), the app shows the download banner instead. The menu (macOS: app menu; Windows and Linux: Help) has **Check for Updates…** and the checkbox **Check for Updates Automatically**, stored in `configDir/updates.json`.

**Files on the release.** electron-builder writes the update files because `electron-builder.yml` has a `publish` entry (provider `github`); `--publish never` still keeps it from uploading. The `package` job uploads them with the installers and the draft release carries them:

- `latest-mac.yml` and `Frameshell-<version>-mac-{arm64,x64}.zip` (+ `.zip.blockmap`): the macOS update. The zip target exists for the updater; the DMG is for first installs (`dmg.writeUpdateInfo: false`).
- `latest-linux.yml`: the AppImage update (its block map is inside the AppImage).
- Windows `latest.yml` is not uploaded: Windows only gets the banner.

Never rename or re-zip these files by hand: `latest-*.yml` holds their names, sizes and SHA-512.

**Daemon after an update.** The first start of a new version stops a daemon of the old version when nobody else is connected and no job is queued or running, or when it speaks another protocol; the app then starts its own (`apps/desktop/src/main/stale-daemon.ts`). A busy daemon is kept and exits on its idle timer.

**Test with a real release** (manual, needs two tagged versions): install version N, publish N+1, start N. macOS and AppImage: the banner says "ready" within a minute; Restart to Update must come back as N+1 (About), and `frameshell status` in its terminal must name a new daemon pid. Windows and `.deb`: the banner links to N+1's release page.

## npm plugins

The official plugins `@frameshell/whisper-cpp`, `@frameshell/hyperframes`, `@frameshell/remotion`, `@frameshell/blender`, `@frameshell/openai-speech`, `@frameshell/openai-transcription` and `@frameshell/higgsfield` (`plugins/*`) are published to npm, so `frameshell plugin install @frameshell/whisper-cpp` works outside the repo. `scripts/plugins-npm.mjs` does the work. The `npm plugins` job of the Release workflow runs it on every trigger.

| Command | Does |
|---|---|
| `node scripts/plugins-npm.mjs verify` | Checks each `package.json` and `frameshell-plugin.json`: `@frameshell/` name, semver version equal in both files, Apache-2.0, `publishConfig` (`access: public`, `provenance: true`), `repository` with `directory`, `files` covering `dist`, the manifest and its skills, no `workspace:` runtime dependency. Needs no build and no network. `pnpm test` runs it. |
| `node scripts/plugins-npm.mjs dry-run [dir]` | `verify`, then `pnpm pack` each plugin (pnpm rewrites `workspace:` ranges, npm would not), checks the tarball has `package.json`, the manifest, its `main`, its skills, `README.md` and `LICENSE` and no `src/` or `test/`, then `npm publish <tarball> --dry-run` for each version npm does not have yet (npm 11 refuses a dry run over a published version). Needs the plugins built. CI runs it on every pull request (`ci.yml`, Linux). Tarballs land in `dir` (default: a temp dir). |
| `node scripts/plugins-npm.mjs publish` | `dry-run`, then `npm stage publish <tarball> --access public --provenance` for each version npm does not have yet: the version is uploaded but not public until a maintainer approves it. Release workflow only. |

**Versions.** Each plugin has its own semver version in its `package.json`, and `frameshell-plugin.json` must carry the same one. A release publishes only versions npm lacks, so bump a plugin's version (both files) when it changed; an unchanged plugin is skipped, never republished. A prerelease version (`0.2.0-beta.1`) goes to the `next` dist-tag, any other to `latest`. A plugin's version is part of the clip render cache key (SPEC §6.5), so bumping `@frameshell/hyperframes` re-renders its clips.

**When.** Nothing reaches npm from a tag alone. Publishing the reviewed draft release (step 6 of [Cut a release](#cut-a-release)) fires the `release: published` event, and the `npm plugins` job stages each new version. It tries every package, also after npm refuses one, and fails at the end if any was refused. Its summary lists each package as staged, skipped or failed. A staged version is public only once approved:

```sh
npm stage list @frameshell/hyperframes      # the stage id of each staged version
npm stage download <stage-id>               # optional: inspect the tarball
npm stage approve <stage-id>                # asks for 2FA, then publishes
```

The package page on npmjs.com can approve it too. `npm stage reject <stage-id>` deletes a staged version, so it can be staged again.

**Authentication and provenance.** The job publishes with npm [trusted publishing](https://docs.npmjs.com/trusted-publishers): npm authenticates the Release workflow by its GitHub OIDC identity (`id-token: write`), so no npm token or repository secret exists. The same identity signs each package's provenance, and npm shows where it was built. It needs npm 11.5.1 or later (the job installs a pinned npm 11) and a **public** repository whose URL matches `repository.url`. A package without a trusted publisher set up for this workflow is refused.

**Retry.** When the `npm plugins` job fails after the release is published, fix the cause, then run **Actions → Release → Run workflow** on `main` with `npm_publish_tag` set to the release tag (`v0.4.0`). It skips the app build, checks that the release is published, and stages that tag's plugins with `main`'s `scripts/plugins-npm.mjs`; versions already on npm are skipped, and a version already staged fails: approve or reject the staged ones before the retry. From a terminal: `gh workflow run release.yml -f npm_publish_tag=v0.4.0`.

**ENEEDAUTH** ("need auth") from `npm stage publish` means npm got no token from trusted publishing. npm logs the reason only at the verbose level, which the publish uses: look for the `oidc` lines above the error. A failed token exchange usually means the package's Trusted Publisher on npmjs.com does not match the workflow exactly (user `ThomasPraun`, repository `frameshell`, workflow `release.yml`, no environment). npm does not check those fields when they are saved.

### Without npm: install from a tarball

Until a version is on npm (or for a build of a branch), install the packed plugin directly. `frameshell plugin install` takes a local tarball made by `npm pack` or `pnpm pack`:

```sh
node scripts/plugins-npm.mjs dry-run ./packs        # after building: writes ./packs/frameshell-whisper-cpp-<version>.tgz, …
cd <project> && frameshell plugin install <repo>/packs/frameshell-whisper-cpp-0.1.0.tgz   # copied to vendor/
```

The pin is `file:<path>#sha256=<digest>`: always project-relative (ADR 0008): a tarball from outside the project is first copied to `<project>/vendor/<file>`, never overwriting a copy with other content (a rebuild of the same version goes to `vendor/<stem>-<digest>.tgz`), so a clone that carries `vendor/` installs it too. Trust covers those bytes: a tarball whose content no longer matches the digest is never installed, and the plugin shows as failed until it is reinstalled. Directories are refused; pack them first.

### npm setup (once, by the maintainer)

1. Create the `frameshell` organization on [npmjs.com](https://www.npmjs.com/org/create) (free plan, public packages). It owns the `@frameshell` scope.
2. For each package (`@frameshell/whisper-cpp`, `@frameshell/hyperframes`, `@frameshell/remotion`, `@frameshell/blender`, `@frameshell/openai-speech`, `@frameshell/openai-transcription`, `@frameshell/higgsfield`): npmjs.com → the package → **Settings** → **Trusted Publisher** → **GitHub Actions**, with organization or user `ThomasPraun`, repository `frameshell`, workflow filename `release.yml`, environment empty. Under **Allowed actions**, leave **Allow npm publish** and **Allow npm dist-tag** unchecked: the workflow only stages (`npm stage publish`, always allowed), and each version waits for your 2FA approval. Then **Set up connection**. A connection cannot be edited: to change it, delete it and set it up again. A new connection stays *Pending validation* until the workflow stages through it, and lapses if that does not happen within about two days: set it up shortly before the first release that stages a new version of that package.
3. In the same settings, under **Publishing access**, choose **Require two-factor authentication and disallow bypass 2fa tokens**, then **Update Package Settings**. Trusted publishing still works.

npm sets up a trusted publisher only on a package that exists. If npm refuses step 2 for a package never published, publish its first version once by hand, with your account's 2FA, then return to step 2:

```sh
pnpm build
node scripts/plugins-npm.mjs dry-run ./packs
npm login
npm publish ./packs/frameshell-whisper-cpp-<version>.tgz --access public --provenance=false
```

`--provenance=false` is needed because provenance can only be generated in CI. That version carries no provenance; every later one does.

## macOS signing secrets

If none of these secrets exist, the macOS job builds **unsigned** DMGs and puts a warning in the job summary. Gatekeeper then blocks the app on first launch. If only some of them exist, the job **fails** and names the missing secrets. It never falls back to an unsigned build silently.

Add them under **Settings → Secrets and variables → Actions → New repository secret**, or with `gh secret set <NAME>`. The names must match exactly.

| Secret | Required | Value |
|---|---|---|
| `MACOS_CERTIFICATE_P12_BASE64` | always, to sign | Developer ID Application certificate and private key, exported as `.p12`, base64-encoded |
| `MACOS_CERTIFICATE_PASSWORD` | always, to sign | Password chosen when exporting the `.p12` |
| `APPLE_API_KEY_P8_BASE64` | option A (recommended) | App Store Connect API key file `AuthKey_<KEYID>.p8`, base64-encoded |
| `APPLE_API_KEY_ID` | option A | Key ID of that API key (10 characters) |
| `APPLE_API_ISSUER` | option A | Issuer ID (UUID) shown above the API keys list |
| `APPLE_ID` | option B | Apple Account email of a member of the developer team |
| `APPLE_APP_SPECIFIC_PASSWORD` | option B | App-specific password for that Apple Account |
| `APPLE_TEAM_ID` | option B | 10-character Team ID |

Set the certificate and **one** notarization option. Option A (API key) is recommended because it is not tied to a person's Apple Account or its 2FA. If both options are set, the job uses option A.

### Create the Developer ID certificate

Only the Account Holder of the Apple Developer team can create a Developer ID certificate.

1. On a Mac: **Keychain Access → Certificate Assistant → Request a Certificate From a Certificate Authority**. Enter your email, choose "Saved to disk", and save the `.certSigningRequest`.
2. Go to [developer.apple.com/account/resources/certificates](https://developer.apple.com/account/resources/certificates/add), choose **Developer ID Application**, upload the request, and download the `.cer`.
3. Double-click the `.cer` to add it to the login keychain. It must appear together with its private key under **My Certificates**.
4. In Keychain Access, right-click **Developer ID Application: <name> (<TEAMID>)** → **Export** → `.p12`, and set a strong password.
5. Store both secrets:

   ```sh
   base64 -i DeveloperID.p12 | gh secret set MACOS_CERTIFICATE_P12_BASE64 -R ThomasPraun/frameshell
   gh secret set MACOS_CERTIFICATE_PASSWORD -R ThomasPraun/frameshell   # paste the export password
   ```

6. Delete the exported `.p12` from disk.

### Option A: App Store Connect API key

1. In [App Store Connect → Users and Access → Integrations → App Store Connect API](https://appstoreconnect.apple.com/access/integrations/api), open **Team Keys** and generate a key with the **Developer** role.
2. Download `AuthKey_<KEYID>.p8`. Apple lets you download it only once.
3. Note the **Key ID** (in the key's row) and the **Issuer ID** (above the table).
4. Store the three secrets:

   ```sh
   base64 -i AuthKey_ABC123DEFG.p8 | gh secret set APPLE_API_KEY_P8_BASE64 -R ThomasPraun/frameshell
   gh secret set APPLE_API_KEY_ID -R ThomasPraun/frameshell --body ABC123DEFG
   gh secret set APPLE_API_ISSUER -R ThomasPraun/frameshell --body 00000000-0000-0000-0000-000000000000
   ```

### Option B: Apple ID and app-specific password

1. At [account.apple.com](https://account.apple.com) → **Sign-In and Security → App-Specific Passwords**, generate a password named for example `frameshell-notarize`.
2. Find the Team ID at [developer.apple.com/account](https://developer.apple.com/account) → **Membership details**.
3. Store `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` with `gh secret set`.

### Check the secrets without releasing

After the workflow is on `main`, run **Actions → Release → Run workflow**. The macOS job summary should say "Signed with the Developer ID certificate and notarized", and the "Check notarization" step should pass. Nothing is published.

Linux needs no secrets. Windows signs through SignPath: see the next section.

## Windows signing (SignPath)

The Windows app and installer are signed by [SignPath.io](https://about.signpath.io) with a certificate of [SignPath Foundation](https://signpath.org), free for open source projects (ADR 0051). The publisher shown by Windows is "SignPath Foundation". The project's side of the Foundation's conditions is [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md) and [PRIVACY.md](../PRIVACY.md); keep both true.

Until the secret and the three variables below exist, the Windows job builds **unsigned**, as before, and the job summary warns about SmartScreen. If only some exist, the job **fails** and names what is missing. Pull requests never sign.

| Name | Kind | Value |
|---|---|---|
| `SIGNPATH_API_TOKEN` | repository **secret** | API token of a SignPath user with the *submitter* role on the project (a CI user, not your own login) |
| `SIGNPATH_ORGANIZATION_ID` | repository **variable** | Organization ID (UUID), from SignPath → Settings |
| `SIGNPATH_PROJECT_SLUG` | repository **variable** | The project's slug, for example `frameshell` |
| `SIGNPATH_SIGNING_POLICY_SLUG` | repository **variable** | The release signing policy's slug, for example `release-signing` |

```sh
gh secret set SIGNPATH_API_TOKEN -R ThomasPraun/frameshell        # paste the token
gh variable set SIGNPATH_ORGANIZATION_ID -R ThomasPraun/frameshell --body <uuid>
gh variable set SIGNPATH_PROJECT_SLUG -R ThomasPraun/frameshell --body frameshell
gh variable set SIGNPATH_SIGNING_POLICY_SLUG -R ThomasPraun/frameshell --body release-signing
```

### What the Windows job does

1. `package.mjs` stops at `release/win-unpacked` (electron-builder `--dir`).
2. It reads `ProductVersion` from `Frameshell.exe`, uploads `win-unpacked` as a workflow artifact and sends it to SignPath with the artifact configuration `app` ([`.signpath/artifact-configurations/app.xml`](../.signpath/artifact-configurations/app.xml)). The action waits up to an hour for your approval, then replaces `win-unpacked` with the signed copy.
3. `package.mjs --installer` builds the NSIS installer from the signed app (`--prepackaged`), so the installed app is signed too.
4. The installer goes to SignPath with the artifact configuration `installer` ([`installer.xml`](../.signpath/artifact-configurations/installer.xml)): a second approval.
5. `Get-AuthenticodeSignature` must say `Valid` for both files, then the smoke test runs on the signed app.

Both configurations restrict the product name to `Frameshell` and the product version to the value from step 2, as the Foundation requires. The NSIS uninstaller and Electron's DLLs stay unsigned.

### Set up SignPath (once, by the maintainer)

1. Apply at [signpath.org/apply](https://signpath.org/apply). SignPath Foundation reviews the project and sets up the organization and the project for you.
2. Turn on multi-factor authentication on GitHub and on SignPath (a Foundation condition for every team member).
3. Install the SignPath GitHub App on `ThomasPraun/frameshell` (linked from [SignPath's GitHub guide](https://docs.signpath.io/trusted-build-systems/github)), and in SignPath add the predefined trusted build system **GitHub.com** to the organization and link it to the project.
4. In the project, create two artifact configurations with the slugs `app` and `installer`, pasting the XML from `.signpath/artifact-configurations/`. After a change to those files, paste them again.
5. In the release signing policy: turn on **Verify origin**, set the allowed branches to `main` and the release tags `v*` (check in the policy editor how SignPath names a tag ref), require approval by you, and add the pipeline policy that requires GitHub-hosted runners.
6. Create a CI user with the *submitter* role, generate its API token, and set the secret and variables above.
7. Run **Actions → Release → Run workflow** on `main`. Approve the two requests on signpath.io. The Windows job summary must say "signed through SignPath", and the "check both signatures" step must print `Valid` with `CN=SignPath Foundation`. Nothing is published.

SmartScreen can still warn on the first downloads of a newly signed release until the certificate has reputation; it no longer shows "Unknown publisher".

## Microsoft Store

The Store package is the way to install on Windows without the SmartScreen window (ADR 0060). The Windows job packs it from the same app as the installer (`package.mjs --store`), installs a copy signed with a throwaway certificate, tests that copy, and uploads the unsigned package as the workflow artifact `store-package`. It never goes on the GitHub release: Windows does not install an unsigned package.

Three repository **variables** (not secrets) give it the identity Partner Center assigned. None set: a test identity, which the Store refuses. Only some set: the job fails.

| Variable | Value, from Partner Center → the app → **Product identity** |
|---|---|
| `MSSTORE_IDENTITY_NAME` | Package/Identity/Name, for example `12345ThomasPraun.Frameshell`. It must contain `Frameshell`: the app recognizes a Store install by it |
| `MSSTORE_PUBLISHER` | Package/Identity/Publisher, `CN=` and a UUID |
| `MSSTORE_PUBLISHER_DISPLAY_NAME` | Package/Properties/PublisherDisplayName |

### Set up the Store (once, by the maintainer)

1. Open [storedeveloper.microsoft.com](https://storedeveloper.microsoft.com), choose **Individual developer** and verify your identity with a government ID and a selfie. It is free from that page. An individual account cannot become a company account later.
2. In Partner Center → **Apps and games** → **New product** → **MSIX or PWA app**, reserve the name **Frameshell**.
3. Copy the three values of **Product identity** into the variables above:

   ```sh
   gh variable set MSSTORE_IDENTITY_NAME -R ThomasPraun/frameshell --body <name>
   gh variable set MSSTORE_PUBLISHER -R ThomasPraun/frameshell --body "CN=<uuid>"
   gh variable set MSSTORE_PUBLISHER_DISPLAY_NAME -R ThomasPraun/frameshell --body "<publisher name>"
   ```

4. Run **Actions → Release → Run workflow** on `main` (or cut a release) and download the `store-package` artifact.

### Submit a version

1. In Partner Center, start a submission (or an update) and upload the `.appx` under **Packages**.
2. First time only: price **Free**, all markets; category **Photo & video**; privacy policy `https://github.com/ThomasPraun/frameshell/blob/main/PRIVACY.md`; age rating questionnaire; description, at least one screenshot. The **first lines of the description** must name what the app depends on (policy 10.2.4): it downloads ffmpeg, whisper.cpp and headless Chrome on first use, and Blender scenes need the person's own Blender. If you offer the generated voices or footage, say that they use generative AI (policy 11.16).
3. Under **Submission options**, `runFullTrust` asks why: "Frameshell is a desktop video editor (Electron). It runs ffmpeg and other local tools, opens a terminal, and reads and writes the person's project folders."
4. Submit. Certification takes up to three business days. Install it from the Store on a PC that never had Frameshell, connect Claude Desktop, and only then link it from the website.

## Cut a release

1. On `main`, move the `[Unreleased]` entries in `CHANGELOG.md` under `## [x.y.z] - YYYY-MM-DD`, bump the version of each official plugin that changed since its last npm release (its `package.json` and `frameshell-plugin.json`), set `FALLBACK_VERSION` in `website/src/site.ts` to `x.y.z`, and merge that change.
2. Tag the merge commit and push the tag:

   ```sh
   git switch main && git pull
   git tag -a v0.1.0 -m "Frameshell 0.1.0"
   git push origin v0.1.0
   ```

3. Wait for the **Release** workflow and approve the two Windows signing requests on signpath.io (when SignPath is set up). Read each job summary: the macOS job must say *notarized*, the Windows job *signed through SignPath*. If it says *unsigned*, the secrets are missing. Delete the draft and the tag, add the secrets, and tag again.
4. Open the draft release. Download the DMG on a Mac that has never run Frameshell and open it: the app must start with no Gatekeeper warning. `spctl --assess --type execute -vv /Applications/Frameshell.app` must print `source=Notarized Developer ID`.
5. Upload the workflow's `store-package` artifact to Partner Center, once the Store is set up (see [Microsoft Store](#microsoft-store)).
6. Edit the notes if needed, then **Publish release**. This stages the official plugins whose version is new to npm: check the `npm plugins` job, approve each staged version (`npm stage approve`, see [npm plugins](#npm-plugins)), then `npm view @frameshell/hyperframes version`. It also rebuilds frameshell.dev: check that the **Website redeploy** workflow passed.

A broken tag can be deleted before publishing: `git push --delete origin v0.1.0 && git tag -d v0.1.0`, then delete the draft.

## Build locally

```sh
pnpm install && pnpm build
node apps/desktop/scripts/release/package.mjs --dir   # unpacked app for this machine only
node apps/desktop/scripts/release/package.mjs          # installers for this OS
FRAMESHELL_E2E_APP="$PWD/apps/desktop/release/mac-arm64/Frameshell.app/Contents/MacOS/Frameshell" \
  pnpm --filter @frameshell/desktop exec playwright test
```

Local builds are unsigned unless you export the signing variables above. Output goes to `apps/desktop/release/`, which git ignores.

## Not done yet

- **Store upload**: by hand in Partner Center (ADR 0060).
- **Linux arm64 and Windows arm64** are not built.
- **Windows auto-update**: Windows only shows the banner (see [Updates](#updates)). Signing (ADR 0051) unblocks electron-updater installs on Windows; not done yet.
