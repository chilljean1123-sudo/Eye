"use client";

import type { InstalledCustomApp } from "./custom-app-types";
import {
  blobToAppIcon,
  generateCustomAppRuntimeId,
  installCustomAppAsync,
  loadInstalledCustomApps,
  normalizeCustomAppManifest,
} from "./custom-app-storage";
import { hydrateKvDb } from "./kv-db";

const KAJI_BASE = "/kaji";
const KAJI_MANIFEST_ID = "kaji.photobooth";
const KAJI_BUNDLED_VERSION = "1.0.0";
const KAJI_SEEDED_VERSION_KEY = "ai_phone_kaji_seeded_version";

function versionParts(version: string): number[] {
  return String(version || "")
    .split(/[.\-+]/)
    .map(part => Number.parseInt(part, 10) || 0);
}

function compareVersion(left: string, right: string): number {
  const a = versionParts(left);
  const b = versionParts(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function isKajiApp(app: InstalledCustomApp): boolean {
  return String(app.manifest?.id || "").toLowerCase() === KAJI_MANIFEST_ID || app.name === "咔叽";
}

async function buildBundledKajiApp(existing: InstalledCustomApp | null): Promise<InstalledCustomApp> {
  const [manifestResponse, htmlResponse, iconResponse] = await Promise.all([
    fetch(`${KAJI_BASE}/manifest.json`, { cache: "no-cache" }),
    fetch(`${KAJI_BASE}/index.html`, { cache: "no-cache" }),
    fetch(`${KAJI_BASE}/icon.png`, { cache: "force-cache" }).catch(() => null),
  ]);
  if (!manifestResponse.ok || !htmlResponse.ok) {
    throw new Error("咔叽资源读取失败");
  }
  const manifest = normalizeCustomAppManifest(await manifestResponse.json());
  const entryHtml = await htmlResponse.text();
  const iconDataUrl = iconResponse && iconResponse.ok
    ? await blobToAppIcon(await iconResponse.blob())
    : existing?.iconDataUrl;
  return {
    id: existing?.id || generateCustomAppRuntimeId(manifest.id || manifest.name),
    name: manifest.name,
    version: manifest.version,
    author: manifest.author,
    description: manifest.description,
    iconDataUrl,
    entryHtml,
    permissions: manifest.permissions ?? [],
    manifest,
    assets: {},
    installedAt: existing?.installedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

type KajiInstallResult = { app: InstalledCustomApp; installedNow: boolean } | null;

let kajiInstallInFlight: Promise<KajiInstallResult> | null = null;

async function installKajiApp(): Promise<KajiInstallResult> {
  await hydrateKvDb();

  const existing = loadInstalledCustomApps().find(isKajiApp) ?? null;
  if (existing && compareVersion(existing.version, KAJI_BUNDLED_VERSION) >= 0) {
    return { app: existing, installedNow: false };
  }

  const seededVersion = window.localStorage.getItem(KAJI_SEEDED_VERSION_KEY);
  if (!existing && seededVersion === KAJI_BUNDLED_VERSION) return null;

  const app = await buildBundledKajiApp(existing);
  const installed = await installCustomAppAsync(app);
  window.localStorage.setItem(KAJI_SEEDED_VERSION_KEY, KAJI_BUNDLED_VERSION);
  return { app: installed, installedNow: true };
}

/**
 * 首次启动时把内置的「咔叽」安装到小手机，并交给桌面壳摆图标。
 * 已安装且版本不旧于内置版本时复用现有安装；用户主动卸载后不会再次强行安装。
 * 并发调用（例如开发模式下的 effect 重放）共享同一次安装，避免同名冲突。
 */
export function ensureKajiAppInstalled(): Promise<KajiInstallResult> {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (!kajiInstallInFlight) {
    kajiInstallInFlight = installKajiApp().finally(() => {
      kajiInstallInFlight = null;
    });
  }
  return kajiInstallInFlight;
}
