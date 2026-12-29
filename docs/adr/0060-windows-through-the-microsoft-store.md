---
status: proposed
---

# Windows also through the Microsoft Store, as an MSIX package

ADR 0051 signs the Windows installer through SignPath Foundation. Signing removes "Unknown publisher" but not the SmartScreen window: a newly signed app can still show it until its certificate or its file gathers reputation, which takes weeks and many downloads ([Microsoft](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)). The owner asked on 2026-12-29 that people on Windows never see that window. The same page says Store installs never show it, and an individual developer account is free. The proposal, waiting for the owner's decision: **publish Frameshell in the Microsoft Store too**. It adds to SPEC decision 16 and ADR 0051 and replaces nothing in them: the installer stays on GitHub Releases, and SignPath signs it once approved.

## Decisions

1. **One app, two packages.** `package.mjs --store` packs the same `win-unpacked` the installer is built from into an `.appx` (electron-builder `appx`, manifest `apps/desktop/build/appx-manifest.xml`). The Store signs it. Not an `.exe` in the Store: Store policy 10.2.9 asks that installer and every executable in it be signed by a paid or SignPath certificate first.
2. **No `unvirtualizedResources`.** Windows keeps what a Store app creates in AppData and the registry private to it. The capability that turns this off is restricted, and in autumn 2026 the Store refused it to other apps (policy 10.6.3), so the package asks only for `runFullTrust`, camera and microphone, and the app lives with the rule:
   - Its own files go to `%USERPROFILE%\.frameshell\{data,config}` instead of AppData (`resolveAppDirs`). Claude Desktop has to run the `frameshell` command kept there, and app, CLI and daemon see the same files with or without package identity.
   - **Install 'frameshell' Command in PATH** cannot write the user PATH: it names the folder to add by hand.
   - Connecting Claude Desktop still edits Claude's own settings file, which Windows allows for a file that already exists.
3. **An address that survives updates.** Each Store update renames the app's folder. The `frameshell` command runs the package's alias (`frameshell-desktop.exe`, under the package family's folder in `%LOCALAPPDATA%\Microsoft\WindowsApps`), and a file beside it loads the CLI of whatever version is installed. AI apps connected once stay connected.
4. **How the app knows.** From its executable's path (`storePackageFamily`): in Node mode Electron says nothing about packages, and CLI and daemon run in Node mode.
5. **The Store updates it.** A Store install never checks GitHub for updates.
6. **Version.** The Store refuses a major of 0, so its package is one major ahead: 0.21.0 is 1.21.0, 1.0.0 will be 2.0.0. The app shows its own version.
7. **Upload by hand.** The Release workflow builds the package and leaves it as a workflow artifact; a maintainer uploads it in Partner Center. Until the identity variables exist it carries a test identity, which the Store refuses. CI installs a copy signed with a throwaway certificate and tests it.

## Consequences

- A person who moves from the installer to the Store starts with fresh settings: their choices and downloads (ffmpeg, whisper.cpp, models) are not carried over. Projects are folders of their own and open as before.
- Explorer's "Edit with Frameshell" entry comes only with the installer. **Open with** works in both.
- What a program run in the app's terminal creates in AppData (for example `npm install -g`) may be visible only from that terminal.
- Uninstalling leaves `%USERPROFILE%\.frameshell`, as the installer leaves its AppData folders.
- Each release needs one more manual step, and the Store reviews it (up to three business days).
