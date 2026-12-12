import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const HELPERS_DIR = path.join(ROOT, "helpers");
export const BIN_DIR = path.join(ROOT, ".cache", "bin");

const HELPERS = [
  { name: "thermal", source: "thermal.swift", frameworks: ["Foundation"] },
  { name: "haptics", source: "haptics.swift", frameworks: ["AppKit", "Foundation"] },
  { name: "ble-gatt", source: "ble-gatt.swift", frameworks: ["CoreBluetooth", "Foundation"] },
  { name: "macos-accelerator", source: "macos-accelerator.swift", frameworks: ["Metal", "Foundation"] },
  { name: "macos-display", source: "macos-display.swift", frameworks: ["AppKit", "CoreGraphics", "Foundation"] },
  { name: "macos-vision", source: "macos-vision.swift", frameworks: ["NaturalLanguage", "Foundation"] },
];

const verifiedBinaryCache = new Map(); // name -> { path, srcMtimeMs }

function checkHelperUpToDate(def) {
  const srcPath = path.join(HELPERS_DIR, def.source);
  const outPath = path.join(BIN_DIR, def.name);
  const cached = verifiedBinaryCache.get(def.name);
  if (cached && cached.path === outPath) {
    try {
      const srcStat = fs.statSync(srcPath);
      if (srcStat.mtimeMs === cached.srcMtimeMs && fs.existsSync(outPath)) {
        return { ready: true, srcPath, outPath, srcMtimeMs: srcStat.mtimeMs };
      }
    } catch {}
    verifiedBinaryCache.delete(def.name);
  }
  if (!fs.existsSync(srcPath)) {
    return { ready: false, error: `Missing helper source: ${srcPath}` };
  }
  fs.mkdirSync(BIN_DIR, { recursive: true });
  const srcStat = fs.statSync(srcPath);
  const binStat = fs.existsSync(outPath) ? fs.statSync(outPath) : null;
  if (binStat && binStat.mtimeMs >= srcStat.mtimeMs) {
    verifiedBinaryCache.set(def.name, { path: outPath, srcMtimeMs: srcStat.mtimeMs });
    return { ready: true, srcPath, outPath, srcMtimeMs: srcStat.mtimeMs };
  }
  return { ready: false, srcPath, outPath, srcMtimeMs: srcStat.mtimeMs };
}

export function ensureHelperBinary(name) {
  const def = HELPERS.find((h) => h.name === name);
  if (!def) return { ok: false, reason: `Unknown helper: ${name}` };
  if (process.platform !== "darwin") {
    return { ok: false, reason: `Swift hardware helpers require macOS (running ${process.platform})` };
  }

  const state = checkHelperUpToDate(def);
  if (state.error) return { ok: false, reason: state.error };
  if (state.ready) return { ok: true, path: state.outPath, cached: true };

  const args = [state.srcPath, "-o", state.outPath, ...def.frameworks.flatMap((fw) => ["-framework", fw])];
  try {
    execFileSync("swiftc", args, { stdio: "pipe" });
    verifiedBinaryCache.set(def.name, { path: state.outPath, srcMtimeMs: state.srcMtimeMs });
    return { ok: true, path: state.outPath, cached: false };
  } catch (err) {
    return { ok: false, reason: String(err?.stderr || err?.message || err).slice(0, 400) };
  }
}

export async function ensureHelperBinaryAsync(name) {
  const def = HELPERS.find((h) => h.name === name);
  if (!def) return { ok: false, reason: `Unknown helper: ${name}` };
  if (process.platform !== "darwin") {
    return { ok: false, reason: `Swift hardware helpers require macOS (running ${process.platform})` };
  }

  const state = checkHelperUpToDate(def);
  if (state.error) return { ok: false, reason: state.error };
  if (state.ready) return { ok: true, path: state.outPath, cached: true };

  const args = [state.srcPath, "-o", state.outPath, ...def.frameworks.flatMap((fw) => ["-framework", fw])];
  try {
    await execFileAsync("swiftc", args, { maxBuffer: 4 * 1024 * 1024 });
    verifiedBinaryCache.set(def.name, { path: state.outPath, srcMtimeMs: state.srcMtimeMs });
    return { ok: true, path: state.outPath, cached: false };
  } catch (err) {
    return { ok: false, reason: String(err?.stderr || err?.message || err).slice(0, 400) };
  }
}

export function buildAllHelpers() {
  return HELPERS.map((h) => ({ name: h.name, ...ensureHelperBinary(h.name) }));
}

export async function buildAllHelpersAsync() {
  return Promise.all(HELPERS.map(async (h) => ({ name: h.name, ...(await ensureHelperBinaryAsync(h.name)) })));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const results = await buildAllHelpersAsync();
  for (const r of results) {
    console.log(r.ok ? `[ok] ${r.name} -> ${r.path}${r.cached ? " (cached)" : ""}` : `[skip] ${r.name}: ${r.reason}`);
  }
  const failed = results.filter((r) => !r.ok && process.platform === "darwin");
  if (failed.length) process.exit(1);
}
