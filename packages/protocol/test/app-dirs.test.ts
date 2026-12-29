import { describe, expect, it } from "vitest";
import { isStoreAlias, resolveAppDirs, storeAliasPath, storePackageFamily } from "../src/index.js";

const STORE_EXE = "C:\\Program Files\\WindowsApps\\12345ThomasPraun.Frameshell_1.21.0.0_x64__wq4vpk76zdmwm\\app\\Frameshell.exe";

// Literal paths are also where earlier releases put binaries (data) and, except
// on Linux, trust (config): installs and decisions are found after an upgrade.
describe("resolveAppDirs", () => {
  it("uses Application Support on macOS for data and config", () => {
    expect(resolveAppDirs({}, "darwin", "/Users/ana")).toEqual({
      dataDir: "/Users/ana/Library/Application Support/Frameshell",
      configDir: "/Users/ana/Library/Application Support/Frameshell",
    });
  });

  it("follows XDG on Linux, with the spec defaults when unset", () => {
    expect(resolveAppDirs({}, "linux", "/home/ana")).toEqual({
      dataDir: "/home/ana/.local/share/frameshell",
      configDir: "/home/ana/.config/frameshell",
    });
    expect(resolveAppDirs({ XDG_DATA_HOME: "/xdg/data", XDG_CONFIG_HOME: "/xdg/config" }, "linux", "/home/ana")).toEqual({
      dataDir: "/xdg/data/frameshell",
      configDir: "/xdg/config/frameshell",
    });
  });

  it("keeps large binaries out of the roaming profile on Windows", () => {
    const env = { LOCALAPPDATA: "C:\\Users\\ana\\AppData\\Local", APPDATA: "C:\\Users\\ana\\AppData\\Roaming" };
    expect(resolveAppDirs(env, "win32", "C:\\Users\\ana")).toEqual({
      dataDir: "C:\\Users\\ana\\AppData\\Local\\Frameshell",
      configDir: "C:\\Users\\ana\\AppData\\Roaming\\Frameshell",
    });
  });

  it("keeps a Microsoft Store install's files outside AppData, where Claude Desktop can run its command (ADR 0060)", () => {
    const env = { LOCALAPPDATA: "C:\\Users\\ana\\AppData\\Local", APPDATA: "C:\\Users\\ana\\AppData\\Roaming" };
    expect(resolveAppDirs(env, "win32", "C:\\Users\\ana", STORE_EXE)).toEqual({
      dataDir: "C:\\Users\\ana\\.frameshell\\data",
      configDir: "C:\\Users\\ana\\.frameshell\\config",
    });
  });

  it("lets FRAMESHELL_DATA_DIR and FRAMESHELL_CONFIG_DIR win everywhere", () => {
    const env = { FRAMESHELL_DATA_DIR: "/tmp/d", FRAMESHELL_CONFIG_DIR: "/tmp/c", XDG_DATA_HOME: "/xdg" };
    expect(resolveAppDirs(env, "linux", "/home/ana")).toEqual({ dataDir: "/tmp/d", configDir: "/tmp/c" });
  });
});

describe("Microsoft Store install", () => {
  it("is told by the executable's folder, whose family name has no version", () => {
    expect(storePackageFamily(STORE_EXE)).toBe("12345ThomasPraun.Frameshell_wq4vpk76zdmwm");
    expect(storePackageFamily("C:\\Users\\ana\\AppData\\Local\\Programs\\Frameshell\\Frameshell.exe")).toBeNull();
    // A node from the Store is not Frameshell.
    expect(storePackageFamily("C:\\Program Files\\WindowsApps\\OpenJS.NodeJS_24.0.0.0_x64__abc\\node.exe")).toBeNull();
  });

  it("runs from any version through the alias in its family's folder", () => {
    const alias = storeAliasPath("Frameshell_abc", "C:\\L");
    expect(alias).toBe("C:\\L\\Microsoft\\WindowsApps\\Frameshell_abc\\frameshell-desktop.exe");
    expect(isStoreAlias(alias)).toBe(true);
    expect(isStoreAlias(STORE_EXE)).toBe(false);
  });
});
