import { App } from "@capacitor/app";
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";
import { platform } from "../config";

const REPO = "njmtech-study-tools/njmtech-messaging";
const DISMISSED_KEY = "update.dismissed";

interface Progress {
  loaded: number;
  total: number;
  percent: number;
}

interface AppUpdaterPlugin {
  canInstall(): Promise<{ granted: boolean }>;
  openInstallSettings(): Promise<void>;
  download(options: { url: string }): Promise<void>;
  addListener(event: "progress", cb: (p: Progress) => void): Promise<PluginListenerHandle>;
}

const AppUpdater = registerPlugin<AppUpdaterPlugin>("AppUpdater");

export interface UpdateInfo {
  /** Latest released version, e.g. "0.1.3". */
  version: string;
  /** Installed version. */
  current: string;
  /** Release notes (GitHub release body, may be empty). */
  notes: string;
  /** Direct download URL of the .apk asset. */
  url: string;
}

/** Only sideloaded Android builds can install their own APK. */
export const updatesSupported = () => platform === "android";

/** "v1.2.3" → [1,2,3]; missing/garbage parts become 0. */
const parts = (v: string) =>
  v
    .replace(/^v/, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);

/** True when `a` is a strictly higher semver than `b`. */
const isNewer = (a: string, b: string) => {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) {
    const [xi, yi] = [x[i] ?? 0, y[i] ?? 0];
    if (xi !== yi) return xi > yi;
  }
  return false;
};

export async function currentVersion(): Promise<string> {
  if (!updatesSupported()) return "";
  return (await App.getInfo()).version;
}

/**
 * Handoff from the launch auto-check to the Settings install flow: the guard
 * stashes the found update here and routes to Settings, which picks it up so the
 * user lands straight on the install prompt (with its download progress UI).
 */
let pendingUpdate: UpdateInfo | null = null;
export const setPendingUpdate = (u: UpdateInfo | null) => {
  pendingUpdate = u;
};
export const takePendingUpdate = () => {
  const u = pendingUpdate;
  pendingUpdate = null;
  return u;
};

/**
 * The version the user chose to skip from the launch prompt (device-local).
 * Only the launch auto-check honours this; a manual "Check for updates" ignores it.
 */
export async function dismissedVersion(): Promise<string> {
  const { value } = await Preferences.get({ key: DISMISSED_KEY });
  return value ?? "";
}

export async function dismissUpdate(version: string): Promise<void> {
  await Preferences.set({ key: DISMISSED_KEY, value: version });
}

/** Returns update info when a newer release exists, otherwise null. */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  if (!updatesSupported()) return null;
  const current = await currentVersion();
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`Couldn't reach GitHub (${res.status})`);
  const rel = (await res.json()) as {
    tag_name?: string;
    body?: string;
    assets?: { name?: string; browser_download_url?: string }[];
  };
  const latest = String(rel.tag_name ?? "").replace(/^v/, "");
  const apk = (rel.assets ?? []).find((a) => a.name?.endsWith(".apk") && a.browser_download_url);
  if (!latest || !apk?.browser_download_url) return null;
  if (!isNewer(latest, current)) return null;
  return { version: latest, current, notes: String(rel.body ?? ""), url: apk.browser_download_url };
}

/**
 * Ensures Ephemeral is allowed to install packages. If not, opens the system
 * settings screen and returns false so the caller can ask the user to retry.
 */
export async function ensureInstallAllowed(): Promise<boolean> {
  const { granted } = await AppUpdater.canInstall();
  if (!granted) await AppUpdater.openInstallSettings();
  return granted;
}

/** Downloads the APK (reporting 0–100% progress) and launches the installer. */
export async function installUpdate(url: string, onProgress?: (percent: number) => void): Promise<void> {
  let handle: PluginListenerHandle | undefined;
  if (onProgress) {
    handle = await AppUpdater.addListener("progress", (p) => onProgress(p.percent));
  }
  try {
    await AppUpdater.download({ url });
  } finally {
    await handle?.remove();
  }
}
