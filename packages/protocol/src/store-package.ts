import { win32 } from "node:path";

/** The alias the Microsoft Store package declares for the app (`apps/desktop/build/appx-manifest.xml`). */
const STORE_ALIAS = "frameshell-desktop.exe";

/** `<WindowsApps>\<name>_<version>_<arch>_<resources>_<publisher hash>\…`, for a package named after Frameshell. */
const STORE_PACKAGE = /\\WindowsApps\\([^\\_]*frameshell[^\\_]*)_[^\\_]*_[^\\_]*_[^\\_]*_([^\\_]+)\\/i;

/**
 * Package family name of the Microsoft Store install `execPath` belongs to (ADR 0060); null for every other build.
 * Read from the path, not from the process's package identity: the CLI and the daemon run the same executable as
 * plain Node, where Electron says nothing about the package.
 */
export function storePackageFamily(execPath: string = process.execPath): string | null {
  const match = STORE_PACKAGE.exec(execPath);
  return match ? `${match[1]}_${match[2]}` : null;
}

/**
 * The path that starts the Store install `family` whatever its version: the executable's own folder is renamed by
 * every update. The one under the family's folder stays even when the person turns the alias off in Windows' settings.
 */
export function storeAliasPath(family: string, localAppData: string): string {
  return win32.join(localAppData, "Microsoft", "WindowsApps", family, STORE_ALIAS);
}

/** Whether `path` is a Store install's alias. Windows opens it only to run it: `stat` fails on it. */
export function isStoreAlias(path: string): boolean {
  return win32.basename(path).toLowerCase() === STORE_ALIAS;
}
