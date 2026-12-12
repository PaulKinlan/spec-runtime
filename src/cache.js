import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_ARTIFACTS_DIR = path.join(ROOT, ".cache", "artifacts");

const MAX_MEMORY_CACHE_ENTRIES = 256;
const memoryCache = new Map(); // fullPath -> { mtimeMs, artifact }

function touchMemoryCache(fullPath, entry) {
  memoryCache.delete(fullPath);
  memoryCache.set(fullPath, entry);
  if (memoryCache.size > MAX_MEMORY_CACHE_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey !== undefined) memoryCache.delete(oldestKey);
  }
}

export function artifactPath(key, cacheDir = DEFAULT_ARTIFACTS_DIR) {
  const safe = String(key || "");
  if (!/^[a-f0-9_-]+$/i.test(safe)) {
    throw new Error("Invalid cache key");
  }
  return path.join(cacheDir, `${safe}.json`);
}

export function getCachedArtifact(key, cacheDir = DEFAULT_ARTIFACTS_DIR) {
  const p = path.resolve(artifactPath(key, cacheDir));
  let stat;
  try {
    stat = fs.statSync(p);
  } catch {
    memoryCache.delete(p);
    return null;
  }
  const hit = memoryCache.get(p);
  if (hit && hit.mtimeMs === stat.mtimeMs) {
    touchMemoryCache(p, hit);
    return hit.artifact;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    touchMemoryCache(p, { mtimeMs: stat.mtimeMs, artifact: parsed });
    return parsed;
  } catch {
    memoryCache.delete(p);
    return null;
  }
}

export function putCachedArtifact(key, artifact, cacheDir = DEFAULT_ARTIFACTS_DIR) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const p = path.resolve(artifactPath(key, cacheDir));
  const payload = JSON.stringify(artifact, null, 2);
  fs.writeFileSync(p, payload, "utf8");
  try {
    const stat = fs.statSync(p);
    touchMemoryCache(p, { mtimeMs: stat.mtimeMs, artifact });
  } catch {
    memoryCache.delete(p);
  }
  return p;
}

export function listCachedArtifacts(cacheDir = DEFAULT_ARTIFACTS_DIR) {
  if (!fs.existsSync(cacheDir)) return [];
  const out = [];
  for (const name of fs.readdirSync(cacheDir)) {
    if (!name.endsWith(".json")) continue;
    const key = name.slice(0, -".json".length);
    if (!/^[a-f0-9_-]+$/i.test(key)) continue;
    const item = getCachedArtifact(key, cacheDir);
    if (item) out.push(item);
  }
  return out.sort((a, b) => Number(b.generatedAt || 0) - Number(a.generatedAt || 0));
}

export function clearCachedArtifacts(cacheDir = DEFAULT_ARTIFACTS_DIR) {
  const resolvedDir = path.resolve(cacheDir);
  for (const key of [...memoryCache.keys()]) {
    if (key.startsWith(resolvedDir + path.sep)) {
      memoryCache.delete(key);
    }
  }
  if (!fs.existsSync(cacheDir)) return 0;
  let removed = 0;
  for (const name of fs.readdirSync(cacheDir)) {
    if (!name.endsWith(".json")) continue;
    fs.unlinkSync(path.join(cacheDir, name));
    removed += 1;
  }
  return removed;
}
