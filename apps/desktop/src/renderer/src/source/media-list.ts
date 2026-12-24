import type { AssetInfo } from "@frameshell/protocol";

/** The assets the Media view shows: what can be a clip, its name holding `filter`, by name. */
export function mediaItems(assets: readonly AssetInfo[], filter: string): AssetInfo[] {
  const wanted = filter.trim().toLowerCase();
  const name = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  return assets
    .filter((asset) => asset.kind === "media" && asset.path.toLowerCase().includes(wanted))
    .sort((a, b) => name(a.path).localeCompare(name(b.path), undefined, { numeric: true }) || a.path.localeCompare(b.path));
}

/** `seconds` as `m:ss`, or `h:mm:ss` from an hour on; under a minute the tenths show too. */
export function formatLength(seconds: number): string {
  if (seconds < 60) return `${(Math.floor(seconds * 10) / 10).toFixed(1)} s`;
  const whole = Math.floor(seconds);
  const two = (n: number) => String(n).padStart(2, "0");
  const [hours, minutes] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60];
  return hours > 0 ? `${hours}:${two(minutes)}:${two(whole % 60)}` : `${minutes}:${two(whole % 60)}`;
}
