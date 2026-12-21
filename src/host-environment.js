import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { formatHostGuidanceForPrompt, resolveHostGuidance } from "./host-guidance.js";

const DEFAULT_ALLOWLIST = Object.freeze({
  darwin: Object.freeze([
    "pmset",
    "ioreg",
    "scutil",
    "sw_vers",
    "system_profiler",
    "sysctl",
    "defaults",
    "mdls",
    "shortcuts",
    "networksetup",
    "diskutil",
  ]),
  win32: Object.freeze([
    "pnputil",
    "systeminfo",
    "netsh",
    "where",
  ]),
  linux: Object.freeze([
    "uname",
    "lscpu",
    "lsblk",
    "df",
    "lspci",
    "lsusb",
    "sensors",
    "hyprctl",
    "bluetoothctl",
    "wpctl",
    "pactl",
    "upower",
    "gdbus",
    "pw-dump",
    "wayland-info",
    "timedatectl",
    "localectl",
    "hostnamectl",
    "loginctl",
    "brightnessctl",
    "nmcli",
    "xdg-settings",
  ]),
});

const DEFAULT_PROCSYS_PREFIXES = Object.freeze([
  "/sys/class/thermal/",
  "/sys/class/power_supply/",
  "/sys/class/hwmon/",
  "/sys/class/backlight/",
  "/sys/class/drm/",
  "/sys/class/leds/",
  "/sys/devices/system/cpu/cpufreq/",
  "/proc/loadavg",
  "/proc/meminfo",
  "/proc/uptime",
  "/proc/cpuinfo",
  "/proc/stat",
  "/proc/pressure/",
]);

const DEFAULT_BLOCKED_CLI_BINS = Object.freeze([
  "sh",
  "bash",
  "zsh",
  "cmd",
  "powershell",
  "pwsh",
  "rm",
  "sudo",
  "curl",
  "wget",
  "chmod",
  "chown",
  "dd",
  "mkfs",
  "kill",
  "ssh",
  "nc",
  "python",
  "python3",
  "perl",
  "ruby",
  "node",
  "osascript",
]);

const SENSITIVE_NAME_RE = /(?:auth|token|secret|cred|key|cookie|password|oauth|session|private|ssh|gnupg|keyring|\.env|accounts)/i;
const MAX_DISTRO_CLI = 24;
const MAX_USER_CLI = 20;
const MAX_STATE_NAMESPACES = 24;
const MAX_CONFIG_NAMESPACES = 20;
const MAX_DOC_READ_BYTES = 65536;
const MAX_SCRIPT_FILE_BYTES = 262144;
const MAX_SCRIPT_HEADER_BYTES = 4096;
const MAX_JSON_SCHEMA_BYTES = 32768;
const MAX_SKILL_COUNT = 40;
const MAX_PLUGIN_COUNT = 40;

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const MAC_RE = /\b(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}\b/g;
const PEM_BLOCK_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|Bearer\s+[A-Za-z0-9._~+/=-]{12,})\b/g;
const SECRET_ASSIGN_RE = /\b([A-Z0-9_]*(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|PRIVATE_KEY)[A-Z0-9_]*)\s*[:=]\s*["']?[^\s"'`,;]+["']?/gi;

const QUERY_STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "for", "from",
  "get", "have", "how", "i", "in", "into", "is", "it", "let", "like", "me", "my",
  "of", "on", "or", "our", "out", "over", "should", "so", "that", "the", "their",
  "them", "then", "there", "this", "to", "up", "use", "using", "via", "want", "we",
  "with", "would", "you", "your", "api", "app", "build", "call", "create", "host",
  "list", "little", "make", "new", "show", "system", "wrapper", "around", "ability",
  "actually", "work", "also", "access", "capability", "suite", "transport", "bridge",
]);

const ENV_INTERNALS = new WeakMap();

let cachedDefaultEnv = null;

function redactDocText(text) {
  return String(text || "")
    .replace(PEM_BLOCK_RE, "[REDACTED_PRIVATE_KEY]")
    .replace(SECRET_TOKEN_RE, "[REDACTED_TOKEN]")
    .replace(SECRET_ASSIGN_RE, "$1=[REDACTED]")
    .replace(EMAIL_RE, "[REDACTED_EMAIL]")
    .replace(MAC_RE, "[REDACTED_MAC]")
    .replace(IPV4_RE, "[REDACTED_IP]");
}

function capUtf8Text(str, maxChars) {
  const s = String(str || "").trim();
  if (!s || s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
}

function safeRealpath(fsImpl, targetPath) {
  try {
    if (typeof fsImpl.realpathSync === "function") {
      return fsImpl.realpathSync(targetPath);
    }
  } catch {}
  return path.resolve(targetPath);
}

function safeReadUtf8Capped(fsImpl, filePath, maxBytes = MAX_DOC_READ_BYTES) {
  try {
    if (typeof fsImpl.openSync === "function" && typeof fsImpl.readSync === "function" && typeof fsImpl.closeSync === "function") {
      const fd = fsImpl.openSync(filePath, "r");
      try {
        const buf = Buffer.allocUnsafe(maxBytes);
        const bytesRead = fsImpl.readSync(fd, buf, 0, maxBytes, 0);
        return buf.subarray(0, Math.max(0, bytesRead)).toString("utf8");
      } finally {
        try { fsImpl.closeSync(fd); } catch {}
      }
    }
    const raw = fsImpl.readFileSync(filePath, "utf8");
    const buf = Buffer.from(String(raw || ""), "utf8");
    return buf.length > maxBytes ? buf.subarray(0, maxBytes).toString("utf8") : buf.toString("utf8");
  } catch {
    return "";
  }
}

function isSensitivePath(relOrAbsPath) {
  const normalized = String(relOrAbsPath || "").replace(/\\/g, "/");
  if (normalized.includes("/.gemini/config/") || normalized.includes("/.ssh/") || normalized.includes("/.gnupg/")) {
    return true;
  }
  const segments = normalized.split("/").filter(Boolean);
  return segments.some((seg) => SENSITIVE_NAME_RE.test(seg));
}

function tokenizeQuery(raw) {
  const expanded = String(raw || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[./_:@=-]+/g, " ")
    .toLowerCase();
  const out = [];
  const seen = new Set();
  for (const tok of expanded.split(/[^a-z0-9]+/)) {
    if (!tok || tok.length < 2) continue;
    if (QUERY_STOP_WORDS.has(tok)) continue;
    if (seen.has(tok)) continue;
    seen.add(tok);
    out.push(tok);
  }
  return out;
}

function stemToken(tok) {
  if (tok.length > 4 && tok.endsWith("ies")) return `${tok.slice(0, -3)}y`;
  if (tok.length > 4 && tok.endsWith("es")) return tok.slice(0, -2);
  if (tok.length > 3 && tok.endsWith("s") && !tok.endsWith("ss")) return tok.slice(0, -1);
  return tok;
}

function countTokenMatches(text, queryTokens) {
  if (!text || !queryTokens.length) return 0;
  const hay = String(text).toLowerCase();
  const hayWords = new Set(
    hay
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 2)
      .map(stemToken),
  );
  let hits = 0;
  for (const qt of queryTokens) {
    const stem = stemToken(qt);
    if (hayWords.has(stem) || (qt.length >= 4 && hay.includes(qt))) {
      hits += 1;
    }
  }
  return hits;
}

function parseMarkdownSections(mdText) {
  const lines = String(mdText || "").split(/\r?\n/);
  const sections = [];
  let heading = "Overview";
  let body = [];
  const flush = () => {
    const text = body.join("\n").trim();
    if (text) sections.push({ heading, text });
    body = [];
  };
  for (const line of lines) {
    const m = /^#{1,4}\s+(.+?)\s*$/.exec(line);
    if (m) {
      flush();
      heading = m[1];
    } else {
      body.push(line);
    }
  }
  flush();
  return sections;
}

function selectRelevantMarkdownExcerpt(mdText, queryTokens, { maxChars = 650, maxSections = 2, alwaysIncludeIntro = false } = {}) {
  const clean = redactDocText(String(mdText || "").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")).trim();
  if (!clean) return "";
  if (clean.length <= maxChars || !queryTokens.length) {
    return capUtf8Text(clean, maxChars);
  }
  const sections = parseMarkdownSections(clean);
  if (sections.length <= 1) {
    return capUtf8Text(clean, maxChars);
  }
  const scored = sections.map((sec, idx) => ({
    ...sec,
    idx,
    score:
      countTokenMatches(sec.heading, queryTokens) * 3 +
      countTokenMatches(sec.text, queryTokens),
  }));
  const picked = [];
  if (alwaysIncludeIntro && scored[0]) {
    picked.push(scored[0]);
  }
  const sorted = [...scored]
    .filter((s) => (!alwaysIncludeIntro || s.idx !== 0) && s.score > 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx);
  for (const sec of sorted) {
    if (picked.length >= maxSections) break;
    picked.push(sec);
  }
  if (!picked.length) {
    return capUtf8Text(sections[0].text, maxChars);
  }
  picked.sort((a, b) => a.idx - b.idx);
  const perSection = Math.max(180, Math.floor(maxChars / picked.length));
  const combined = picked
    .map((sec) => {
      const snippet = capUtf8Text(sec.text, perSection);
      return sec.idx === 0 && sec.heading === "Overview"
        ? snippet
        : `[${sec.heading}] ${snippet}`;
    })
    .join("\n");
  return capUtf8Text(combined, maxChars);
}

function parseYamlFrontmatter(mdText) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(mdText || ""));
  if (!m) return { name: "", description: "" };
  const lines = m[1].split(/\r?\n/);
  let name = "";
  let description = "";
  let collectingDesc = false;
  const descParts = [];

  for (const raw of lines) {
    if (collectingDesc) {
      if (/^\s+\S/.test(raw)) {
        descParts.push(raw.trim());
        continue;
      }
      collectingDesc = false;
    }
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(raw);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const val = kv[2].trim();
    if (key === "name") {
      name = val.replace(/^["']|["']$/g, "");
    } else if (key === "description") {
      if (val === ">" || val === "|" || val === ">-" || val === "|-") {
        collectingDesc = true;
      } else {
        description = val.replace(/^["']|["']$/g, "");
      }
    }
  }
  if (descParts.length) {
    description = descParts.join(" ").trim();
  }
  return {
    name: redactDocText(name),
    description: capUtf8Text(redactDocText(description), 260),
  };
}

function extractCrossReferences(text) {
  const clis = new Set();
  const statePaths = new Set();
  const src = String(text || "");

  for (const m of src.matchAll(/`([a-z0-9][a-z0-9._-]{2,63})(?:\s[^`]*)?`/gi)) {
    const token = m[1].toLowerCase();
    if (!token.includes("/") && !token.endsWith(".md") && !token.endsWith(".json") && !token.endsWith(".qml")) {
      clis.add(token);
    }
  }
  for (const m of src.matchAll(/(?:~\/\.local\/state|\$\{?XDG_STATE_HOME(?::-[^}]+)?\}?)\/([A-Za-z0-9._/-]{2,120})/g)) {
    const rel = m[1].replace(/\/+$/, "").replace(/[.,;:'")\]`]+$/, "");
    if (rel && !rel.includes("..") && !isSensitivePath(rel)) {
      statePaths.add(rel);
    }
  }
  return { clis, statePaths };
}

function parseOsRelease(text) {
  const out = {
    id: "",
    prettyName: "",
    idLike: "",
    versionId: "",
  };
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().toUpperCase();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key === "ID") out.id = val;
    else if (key === "PRETTY_NAME") out.prettyName = val;
    else if (key === "ID_LIKE") out.idLike = val;
    else if (key === "VERSION_ID") out.versionId = val;
  }
  return out;
}

function safeExists(fsImpl, targetPath) {
  try {
    return Boolean(fsImpl.existsSync(targetPath));
  } catch {
    return false;
  }
}

function isExecutableFile(fsImpl, targetPath) {
  try {
    const st = fsImpl.statSync(targetPath);
    if (!st.isFile()) return false;
    if (typeof fsImpl.accessSync === "function") {
      fsImpl.accessSync(targetPath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function safeReaddirEntries(fsImpl, dirPath) {
  try {
    const entries = fsImpl.readdirSync(dirPath, { withFileTypes: true });
    if (!Array.isArray(entries)) return [];
    return entries.map((e) => {
      if (typeof e === "string") {
        const full = path.join(dirPath, e);
        let isDir = false;
        try {
          isDir = Boolean(fsImpl.statSync(full).isDirectory());
        } catch {}
        return { name: e, isDir };
      }
      return {
        name: String(e?.name || ""),
        isDir: typeof e?.isDirectory === "function" ? Boolean(e.isDirectory()) : false,
      };
    }).filter((e) => Boolean(e.name));
  } catch {
    try {
      const names = fsImpl.readdirSync(dirPath);
      if (!Array.isArray(names)) return [];
      return names
        .map((e) => (typeof e === "string" ? e : String(e?.name || "")))
        .filter(Boolean)
        .map((name) => {
          let isDir = false;
          try {
            isDir = Boolean(fsImpl.statSync(path.join(dirPath, name)).isDirectory());
          } catch {}
          return { name, isDir };
        });
    } catch {
      return [];
    }
  }
}

function safeReaddirNames(fsImpl, dirPath, maxEntries = 5) {
  return safeReaddirEntries(fsImpl, dirPath)
    .map((e) => e.name)
    .sort()
    .slice(0, maxEntries);
}

function buildSearchDirs(osName, env, execPathDirs) {
  if (Array.isArray(execPathDirs)) {
    return [...new Set(execPathDirs.filter(Boolean))];
  }
  const sep = osName === "win32" ? ";" : ":";
  const pathVal = String(env?.PATH || "");
  const dirs = pathVal.split(sep).map((d) => d.trim()).filter(Boolean);
  if (osName === "linux") {
    const home = String(env?.HOME || "").trim();
    dirs.push("/usr/bin", "/usr/local/bin", "/run/current-system/sw/bin");
    if (home) {
      dirs.push(path.posix.join(home, ".local", "bin"));
      dirs.push(path.posix.join(home, ".nix-profile", "bin"));
    }
  } else if (osName === "darwin") {
    dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  }
  return [...new Set(dirs)];
}

function discoverDistroCli(fsImpl, distroId, blockedSet, { shareDir = "/usr/share", binDirs } = {}) {
  const cleanId = String(distroId || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  if (!cleanId) return { items: [], total: 0, entries: [] };
  const prefix = `${cleanId}-`;
  const dirs = Array.isArray(binDirs)
    ? binDirs
    : [
        "/usr/bin",
        "/usr/local/bin",
        path.join(shareDir, cleanId, "bin"),
      ];
  const byName = new Map();
  for (const dir of dirs) {
    for (const entry of safeReaddirEntries(fsImpl, dir)) {
      const name = entry.name;
      if (name !== cleanId && !name.startsWith(prefix)) continue;
      if (name.startsWith(".")) continue;
      if (blockedSet.has(name.toLowerCase())) continue;
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) continue;
      const fullPath = path.join(dir, name);
      if (isExecutableFile(fsImpl, fullPath) && !byName.has(name)) {
        byName.set(name, fullPath);
      }
    }
  }
  const sortedNames = [...byName.keys()].sort();
  const entries = sortedNames.map((name) => ({ name, fullPath: byName.get(name) }));
  return { items: sortedNames.slice(0, MAX_DISTRO_CLI), total: sortedNames.length, entries };
}

function discoverUserBinCli(fsImpl, env, blockedSet) {
  const home = String(env?.HOME || "").trim();
  if (!home) return { items: [], total: 0, entries: [] };
  const localBin = path.join(home, ".local", "bin");
  if (!safeExists(fsImpl, localBin)) return { items: [], total: 0, entries: [] };
  const byName = new Map();
  for (const entry of safeReaddirEntries(fsImpl, localBin)) {
    const name = entry.name;
    if (name.startsWith(".")) continue;
    if (blockedSet.has(name.toLowerCase())) continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) continue;
    const fullPath = path.join(localBin, name);
    if (isExecutableFile(fsImpl, fullPath) && !byName.has(name)) {
      byName.set(name, fullPath);
    }
  }
  const sortedNames = [...byName.keys()].sort();
  const entries = sortedNames.map((name) => ({ name, fullPath: byName.get(name) }));
  return { items: sortedNames.slice(0, MAX_USER_CLI), total: sortedNames.length, entries };
}

function discoverAgentDocs(fsImpl, env, distroId, { shareDir = "/usr/share", etcDir = "/etc" } = {}) {
  const home = String(env?.HOME || "").trim();
  const xdgDataHome = String(env?.XDG_DATA_HOME || (home ? path.join(home, ".local", "share") : "")).trim();
  const xdgConfigHome = String(env?.XDG_CONFIG_HOME || (home ? path.join(home, ".config") : "")).trim();
  const cleanId = String(distroId || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");

  const candidates = [];
  if (home) candidates.push({ filePath: path.join(home, ".agents", "AGENTS.md"), label: "~/.agents/AGENTS.md", priority: 10 });
  if (cleanId) {
    candidates.push({ filePath: path.join(shareDir, cleanId, "AGENTS.md"), label: `${shareDir}/${cleanId}/AGENTS.md`, priority: 9 });
    candidates.push({ filePath: path.join(shareDir, cleanId, "README.md"), label: `${shareDir}/${cleanId}/README.md`, priority: 6 });
    if (xdgDataHome) {
      candidates.push({ filePath: path.join(xdgDataHome, cleanId, "AGENTS.md"), label: `${cleanId}/AGENTS.md`, priority: 8 });
    }
  }
  if (xdgConfigHome) candidates.push({ filePath: path.join(xdgConfigHome, "agents", "AGENTS.md"), label: "~/.config/agents/AGENTS.md", priority: 7 });
  if (etcDir) candidates.push({ filePath: path.join(etcDir, "AGENTS.md"), label: "/etc/AGENTS.md", priority: 5 });
  if (home) {
    candidates.push({ filePath: path.join(home, "AGENTS.md"), label: "~/AGENTS.md", priority: 4 });
    candidates.push({ filePath: path.join(home, "CLAUDE.md"), label: "~/CLAUDE.md", priority: 3 });
  }

  const seenReal = new Set();
  const publicDocs = [];
  const internalDocs = [];

  for (const cand of candidates) {
    if (isSensitivePath(cand.filePath)) continue;
    if (!safeExists(fsImpl, cand.filePath)) continue;
    const real = safeRealpath(fsImpl, cand.filePath);
    if (seenReal.has(real)) continue;
    seenReal.add(real);
    try {
      const st = fsImpl.statSync(cand.filePath);
      if (!st.isFile()) continue;
    } catch {
      continue;
    }
    const raw = safeReadUtf8Capped(fsImpl, cand.filePath, MAX_DOC_READ_BYTES);
    if (!raw || raw.includes("\0")) continue;
    const redacted = redactDocText(raw).trim();
    if (!redacted) continue;
    publicDocs.push(Object.freeze({
      path: cand.filePath,
      label: cand.label,
      chars: redacted.length,
    }));
    internalDocs.push({
      path: cand.filePath,
      label: cand.label,
      priority: cand.priority,
      text: redacted,
    });
  }

  return { publicDocs, internalDocs };
}

function discoverAgentSkills(fsImpl, env, distroId, { shareDir = "/usr/share" } = {}) {
  const home = String(env?.HOME || "").trim();
  const xdgDataHome = String(env?.XDG_DATA_HOME || (home ? path.join(home, ".local", "share") : "")).trim();
  const cleanId = String(distroId || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");

  const skillRoots = [];
  if (home) skillRoots.push(path.join(home, ".agents", "skills"));
  if (cleanId) {
    skillRoots.push(path.join(shareDir, cleanId, "default", "agents", "skills"));
    skillRoots.push(path.join(shareDir, cleanId, "agents", "skills"));
    if (xdgDataHome) {
      skillRoots.push(path.join(xdgDataHome, cleanId, "default", "agents", "skills"));
    }
  }

  const seenReal = new Set();
  const publicSkills = [];
  const internalSkills = [];

  for (const rootDir of skillRoots) {
    if (!rootDir || !safeExists(fsImpl, rootDir)) continue;
    for (const entry of safeReaddirEntries(fsImpl, rootDir)) {
      if (internalSkills.length >= MAX_SKILL_COUNT) break;
      if (!entry.isDir || entry.name.startsWith(".") || SENSITIVE_NAME_RE.test(entry.name)) continue;
      const dir = path.join(rootDir, entry.name);
      const skillPath = path.join(dir, "SKILL.md");
      if (!safeExists(fsImpl, skillPath)) continue;
      const real = safeRealpath(fsImpl, skillPath);
      if (seenReal.has(real)) continue;
      seenReal.add(real);
      const raw = safeReadUtf8Capped(fsImpl, skillPath, MAX_DOC_READ_BYTES);
      if (!raw || raw.includes("\0")) continue;
      const fm = parseYamlFrontmatter(raw);
      const name = fm.name || entry.name;
      const description = fm.description || "";
      const guides = safeReaddirEntries(fsImpl, dir)
        .filter((e) => !e.isDir && /\.md$/i.test(e.name) && e.name.toLowerCase() !== "skill.md" && !SENSITIVE_NAME_RE.test(e.name))
        .map((e) => e.name)
        .sort()
        .slice(0, 16);

      publicSkills.push(Object.freeze({
        name,
        description,
        guides: Object.freeze(guides),
      }));
      internalSkills.push({
        name,
        description,
        dir,
        skillPath,
        guides,
      });
    }
  }

  return { publicSkills, internalSkills };
}

function discoverDistroPlugins(fsImpl, env, distroId, { shareDir = "/usr/share" } = {}) {
  const cleanId = String(distroId || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  if (!cleanId) return { publicPlugins: [], internalPlugins: [] };
  const home = String(env?.HOME || "").trim();
  const xdgDataHome = String(env?.XDG_DATA_HOME || (home ? path.join(home, ".local", "share") : "")).trim();
  const xdgConfigHome = String(env?.XDG_CONFIG_HOME || (home ? path.join(home, ".config") : "")).trim();

  const pluginRoots = [
    path.join(shareDir, cleanId, "shell", "plugins"),
    path.join(shareDir, cleanId, "plugins"),
  ];
  if (xdgDataHome) pluginRoots.push(path.join(xdgDataHome, cleanId, "shell", "plugins"));
  if (xdgConfigHome) pluginRoots.push(path.join(xdgConfigHome, cleanId, "plugins"));

  const seenReal = new Set();
  const publicPlugins = [];
  const internalPlugins = [];

  for (const rootDir of pluginRoots) {
    if (!rootDir || !safeExists(fsImpl, rootDir)) continue;
    for (const entry of safeReaddirEntries(fsImpl, rootDir)) {
      if (internalPlugins.length >= MAX_PLUGIN_COUNT) break;
      if (!entry.isDir || entry.name.startsWith(".") || SENSITIVE_NAME_RE.test(entry.name)) continue;
      const dir = path.join(rootDir, entry.name);
      const real = safeRealpath(fsImpl, dir);
      if (seenReal.has(real)) continue;
      const manifestPath = path.join(dir, "manifest.json");
      const readmePath = path.join(dir, "README.md");
      const hasManifest = safeExists(fsImpl, manifestPath);
      const hasReadme = safeExists(fsImpl, readmePath);
      if (!hasManifest && !hasReadme) continue;
      seenReal.add(real);

      let id = entry.name;
      let name = entry.name;
      let description = "";
      let category = "";
      let aliases = [];
      let defaultKeys = [];

      if (hasManifest) {
        const raw = safeReadUtf8Capped(fsImpl, manifestPath, MAX_JSON_SCHEMA_BYTES);
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            if (typeof parsed.id === "string" && parsed.id.trim()) id = redactDocText(parsed.id.trim());
            if (typeof parsed.name === "string" && parsed.name.trim()) name = redactDocText(parsed.name.trim());
            if (typeof parsed.description === "string" && parsed.description.trim()) {
              description = capUtf8Text(redactDocText(parsed.description.trim()), 200);
            }
            const bw = parsed.barWidget && typeof parsed.barWidget === "object" ? parsed.barWidget : null;
            if (bw) {
              if (!description && typeof bw.description === "string") {
                description = capUtf8Text(redactDocText(bw.description.trim()), 200);
              }
              if (typeof bw.category === "string") category = redactDocText(bw.category.trim());
              if (Array.isArray(bw.aliases)) {
                aliases = bw.aliases.filter((a) => typeof a === "string").map((a) => redactDocText(a)).slice(0, 8);
              }
              if (bw.defaults && typeof bw.defaults === "object" && !Array.isArray(bw.defaults)) {
                defaultKeys = Object.keys(bw.defaults).filter((k) => !SENSITIVE_NAME_RE.test(k)).slice(0, 12);
                const provObj = bw.defaults.providers;
                if (provObj && typeof provObj === "object" && !Array.isArray(provObj)) {
                  const provKeys = Object.keys(provObj).filter((k) => !SENSITIVE_NAME_RE.test(k)).slice(0, 12);
                  if (provKeys.length) {
                    defaultKeys.push(`providers:{${provKeys.join(",")}}`);
                  }
                }
              }
            }
          }
        } catch {}
      }

      if (!description && hasReadme) {
        const raw = safeReadUtf8Capped(fsImpl, readmePath, 2048);
        const firstLine = raw.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith("#"));
        if (firstLine) description = capUtf8Text(redactDocText(firstLine), 200);
      }

      publicPlugins.push(Object.freeze({
        id,
        name,
        description,
        category,
        aliases: Object.freeze(aliases),
        defaultKeys: Object.freeze(defaultKeys),
        hasReadme,
      }));
      internalPlugins.push({
        id,
        name,
        description,
        category,
        aliases,
        defaultKeys,
        dir,
        manifestPath: hasManifest ? manifestPath : null,
        readmePath: hasReadme ? readmePath : null,
      });
    }
  }

  return { publicPlugins, internalPlugins };
}

export function inspectCliScriptHeader(fsImpl, filePath) {
  if (!filePath || isSensitivePath(filePath)) return null;
  try {
    const st = fsImpl.statSync(filePath);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_SCRIPT_FILE_BYTES) return null;
  } catch {
    return null;
  }
  const head = safeReadUtf8Capped(fsImpl, filePath, MAX_SCRIPT_HEADER_BYTES);
  if (!head || head.includes("\0") || !head.startsWith("#!")) return null;

  const lines = head.split(/\r?\n/).slice(0, 60);
  const shebang = lines[0] || "";
  const isPython = /python/i.test(shebang);
  const metaSummary = [];
  const metaArgs = [];
  const metaExamples = [];
  const usageLines = [];
  const commentLines = [];
  let inDocstring = false;
  let docstringQuote = "";
  let docstringDone = false;

  for (let i = 1; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (isPython && !docstringDone) {
      if (inDocstring) {
        const endIdx = trimmed.indexOf(docstringQuote);
        if (endIdx >= 0) {
          const piece = trimmed.slice(0, endIdx).trim();
          if (piece) commentLines.push(piece);
          inDocstring = false;
          docstringDone = true;
        } else if (trimmed) {
          commentLines.push(trimmed);
        }
        continue;
      }
      if (trimmed.startsWith('"""') || trimmed.startsWith("'''")) {
        docstringQuote = trimmed.slice(0, 3);
        const rest = trimmed.slice(3);
        const endIdx = rest.indexOf(docstringQuote);
        if (endIdx >= 0) {
          const piece = rest.slice(0, endIdx).trim();
          if (piece) commentLines.push(piece);
          docstringDone = true;
        } else {
          if (rest.trim()) commentLines.push(rest.trim());
          inDocstring = true;
        }
        continue;
      }
    }

    if (trimmed.startsWith("#")) {
      const body = trimmed.replace(/^#+\s?/, "").trim();
      if (!body) continue;
      const sumMatch = /^[a-z0-9_-]+:summary=(.+)$/i.exec(body);
      if (sumMatch) { metaSummary.push(sumMatch[1].trim()); continue; }
      const argsMatch = /^[a-z0-9_-]+:args=(.+)$/i.exec(body);
      if (argsMatch) { metaArgs.push(argsMatch[1].trim()); continue; }
      const exMatch = /^[a-z0-9_-]+:examples=(.+)$/i.exec(body);
      if (exMatch) { metaExamples.push(exMatch[1].trim()); continue; }
      if (/^[a-z0-9_-]+:hidden=/i.test(body)) continue;
      if (/^usage:/i.test(body)) { usageLines.push(body); continue; }
      if (commentLines.length < 4) commentLines.push(body);
      continue;
    }

    if (/usage:/i.test(trimmed) && usageLines.length < 2) {
      const cleaned = trimmed.replace(/^echo\s+["']?|["']?\s*(?:>&2)?$/g, "").trim();
      if (cleaned) usageLines.push(cleaned);
    }

    if (!trimmed) continue;
    if (metaSummary.length && metaArgs.length) break;
    if (commentLines.length >= 2 && !trimmed.startsWith("set ") && !isPython) break;
  }

  const parts = [];
  if (metaSummary.length) parts.push(metaSummary[0]);
  else if (commentLines.length) parts.push(commentLines.slice(0, 2).join(" "));
  if (metaArgs.length) parts.push(`args: ${metaArgs[0]}`);
  else if (usageLines.length) parts.push(usageLines[0]);
  if (metaExamples.length) parts.push(`ex: ${metaExamples[0]}`);

  if (!parts.length) return null;
  return capUtf8Text(redactDocText(parts.join(" | ")), 380);
}

function discoverXdgNamespaces(fsImpl, baseDir, { maxItems = MAX_STATE_NAMESPACES } = {}) {
  if (!baseDir || !safeExists(fsImpl, baseDir)) return [];
  const topDirs = safeReaddirEntries(fsImpl, baseDir)
    .filter((e) => e.isDir && !e.name.startsWith(".") && !SENSITIVE_NAME_RE.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  const results = [];
  for (const top of topDirs) {
    if (results.length >= maxItems) break;
    results.push(top.name);
  }
  // Breadth-first depth-2 pass: include up to 2 direct child namespaces per top-level dir.
  if (results.length < maxItems) {
    for (const top of topDirs) {
      if (results.length >= maxItems) break;
      const children = safeReaddirEntries(fsImpl, path.join(baseDir, top.name))
        .filter((e) => e.isDir && !e.name.startsWith(".") && !SENSITIVE_NAME_RE.test(e.name))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, 2);
      for (const child of children) {
        if (results.length >= maxItems) break;
        results.push(`${top.name}/${child.name}`);
      }
    }
  }
  return results;
}

function detectDesktop(osName, env) {
  if (osName === "darwin") {
    return { compositor: "aqua", sessionType: "darwin", xdgCurrentDesktop: "macOS" };
  }
  if (osName === "win32") {
    return { compositor: "dwm", sessionType: "win32", xdgCurrentDesktop: "Windows" };
  }
  const xdgCurrentDesktop = String(env?.XDG_CURRENT_DESKTOP || "").trim();
  const hasHyprland = Boolean(env?.HYPRLAND_INSTANCE_SIGNATURE);
  const hasSway = Boolean(env?.SWAYSOCK);
  const hasNiri = Boolean(env?.NIRI_SOCKET);
  const waylandDisplay = String(env?.WAYLAND_DISPLAY || "").trim();
  const x11Display = String(env?.DISPLAY || "").trim();

  let compositor = xdgCurrentDesktop || "unknown";
  if (hasHyprland || /hyprland/i.test(xdgCurrentDesktop)) compositor = "Hyprland";
  else if (hasSway || /sway/i.test(xdgCurrentDesktop)) compositor = "sway";
  else if (hasNiri || /niri/i.test(xdgCurrentDesktop)) compositor = "niri";
  else if (/cosmic/i.test(xdgCurrentDesktop)) compositor = "cosmic";
  else if (/gnome/i.test(xdgCurrentDesktop)) compositor = "mutter";
  else if (/kde|plasma/i.test(xdgCurrentDesktop)) compositor = "kwin";
  else if (/xfce/i.test(xdgCurrentDesktop)) compositor = "xfce";
  else if (/^i3\b/i.test(xdgCurrentDesktop)) compositor = "i3";

  const sessionType = waylandDisplay
    ? "wayland"
    : x11Display
      ? "x11"
      : "headless";

  return {
    compositor,
    sessionType,
    xdgCurrentDesktop: xdgCurrentDesktop || (hasHyprland ? "Hyprland" : hasSway ? "sway" : hasNiri ? "niri" : "unknown"),
  };
}

function detectRuntimeTraits(fsImpl, osName, env, distro) {
  let isWsl = false;
  let isContainer = false;
  let isImmutableRoot = false;
  let initSystem = "unknown";

  if (osName === "darwin") {
    initSystem = "launchd";
  } else if (osName === "win32") {
    initSystem = "scm";
  } else if (osName === "linux") {
    isWsl = Boolean(env?.WSL_DISTRO_NAME || env?.WSL_INTEROP);
    if (!isWsl && safeExists(fsImpl, "/proc/version")) {
      try {
        const procVer = String(fsImpl.readFileSync("/proc/version", "utf8") || "");
        if (/microsoft|wsl/i.test(procVer)) isWsl = true;
      } catch {}
    }

    isContainer = Boolean(
      safeExists(fsImpl, "/.dockerenv") ||
      safeExists(fsImpl, "/run/.containerenv") ||
      env?.container,
    );

    const distroId = String(distro?.id || "").trim().toLowerCase();
    isImmutableRoot = Boolean(
      safeExists(fsImpl, "/run/ostree-booted") ||
      ["nixos", "steamos", "bazzite", "silverblue", "kinoite", "bluefin", "microos", "aeon"].includes(distroId),
    );

    if (safeExists(fsImpl, "/run/systemd/system")) {
      initSystem = "systemd";
    } else if (safeExists(fsImpl, "/run/openrc")) {
      initSystem = "openrc";
    }
  }

  return Object.freeze({
    isWsl,
    isContainer,
    isImmutableRoot,
    initSystem,
  });
}

function detectSubsystems({ osName, distro, desktop, installedSet, availableProcSysPaths }) {
  const subs = [];
  if (osName === "linux") {
    if (distro?.id) subs.push(distro.id.toLowerCase());
    if (desktop.compositor.toLowerCase() === "hyprland" || installedSet.has("hyprctl")) subs.push("hyprland");
    if (installedSet.has("pw-dump") || installedSet.has("wpctl")) subs.push("pipewire");
    if (installedSet.has("upower")) subs.push("upower");
    if (installedSet.has("sensors") || availableProcSysPaths.has("/sys/class/hwmon/")) subs.push("lm-sensors");
    if (installedSet.has("bluetoothctl")) subs.push("bluetooth");
    if (installedSet.has("loginctl")) subs.push("systemd-logind");
    if (installedSet.has("brightnessctl") || availableProcSysPaths.has("/sys/class/backlight/")) subs.push("brightnessctl");
    if (installedSet.has("nmcli")) subs.push("networkmanager");
    if (installedSet.has("lspci")) subs.push("pci");
    if (installedSet.has("lsusb")) subs.push("usb");
    if (availableProcSysPaths.has("/proc/pressure/")) subs.push("psi-pressure");
  } else if (osName === "darwin") {
    if (installedSet.has("ioreg")) subs.push("iokit");
    if (installedSet.has("pmset")) subs.push("power-management");
    if (installedSet.has("shortcuts")) subs.push("shortcuts");
  } else if (osName === "win32") {
    if (installedSet.has("pnputil")) subs.push("pnp");
    if (installedSet.has("netsh")) subs.push("netsh");
  }
  return [...new Set(subs)];
}

export function probeHostEnvironment({
  platform = process.platform,
  arch = process.arch,
  env = process.env,
  fsImpl = fs,
  execPathDirs,
  allowlist = DEFAULT_ALLOWLIST,
  procSysPrefixes = DEFAULT_PROCSYS_PREFIXES,
  blockedCliBins = DEFAULT_BLOCKED_CLI_BINS,
  osReleasePath = "/etc/os-release",
  systemShareDir = "/usr/share",
  systemEtcDir = "/etc",
  distroBinDirs,
  forceRefresh = false,
} = {}) {
  const isDefaultCall =
    !forceRefresh &&
    platform === process.platform &&
    arch === process.arch &&
    env === process.env &&
    fsImpl === fs &&
    execPathDirs === undefined &&
    allowlist === DEFAULT_ALLOWLIST &&
    procSysPrefixes === DEFAULT_PROCSYS_PREFIXES &&
    blockedCliBins === DEFAULT_BLOCKED_CLI_BINS &&
    osReleasePath === "/etc/os-release" &&
    systemShareDir === "/usr/share" &&
    systemEtcDir === "/etc" &&
    distroBinDirs === undefined;

  if (isDefaultCall && cachedDefaultEnv) {
    return cachedDefaultEnv;
  }

  const osName = String(platform || process.platform);
  const archName = String(arch || process.arch);
  const kernelRelease = osName === process.platform ? String(os.release() || "") : "";
  const allowlistedCli = Object.freeze([...(allowlist?.[osName] || [])]);
  const allProcSysPrefixes = Object.freeze([...(procSysPrefixes || [])]);
  const blockedSet = new Set((blockedCliBins || DEFAULT_BLOCKED_CLI_BINS).map((b) => String(b).toLowerCase()));

  const searchDirs = buildSearchDirs(osName, env, execPathDirs);
  const installedAllowlistedCli = [];
  for (const bin of allowlistedCli) {
    let found = false;
    for (const dir of searchDirs) {
      const candidate = path.join(dir, bin);
      if (isExecutableFile(fsImpl, candidate)) {
        found = true;
        break;
      }
      if (osName === "win32" && !bin.toLowerCase().endsWith(".exe")) {
        if (isExecutableFile(fsImpl, `${candidate}.exe`)) {
          found = true;
          break;
        }
      }
    }
    if (found) installedAllowlistedCli.push(bin);
  }

  let distro = null;
  let distroCli = { items: [], total: 0, entries: [] };
  let userBinCli = { items: [], total: 0, entries: [] };
  let xdgStateDir = "";
  let xdgStateNamespaces = [];
  let xdgConfigNamespaces = [];
  let agentDocsResult = { publicDocs: [], internalDocs: [] };
  let agentSkillsResult = { publicSkills: [], internalSkills: [] };
  let distroPluginsResult = { publicPlugins: [], internalPlugins: [] };
  const availableProcSys = [];
  const availableProcSysPaths = new Set();

  if (osName === "linux") {
    try {
      if (safeExists(fsImpl, osReleasePath)) {
        const text = fsImpl.readFileSync(osReleasePath, "utf8");
        distro = parseOsRelease(text);
      }
    } catch {
      distro = null;
    }

    if (distro?.id) {
      distroCli = discoverDistroCli(fsImpl, distro.id, blockedSet, {
        shareDir: systemShareDir,
        binDirs: distroBinDirs,
      });
    }
    userBinCli = discoverUserBinCli(fsImpl, env, blockedSet);

    const home = String(env?.HOME || "").trim();
    xdgStateDir = String(env?.XDG_STATE_HOME || (home ? path.join(home, ".local", "state") : "")).trim();
    const xdgConfigDir = String(env?.XDG_CONFIG_HOME || (home ? path.join(home, ".config") : "")).trim();
    xdgStateNamespaces = discoverXdgNamespaces(fsImpl, xdgStateDir, { maxItems: MAX_STATE_NAMESPACES });
    xdgConfigNamespaces = discoverXdgNamespaces(fsImpl, xdgConfigDir, { maxItems: MAX_CONFIG_NAMESPACES });

    agentDocsResult = discoverAgentDocs(fsImpl, env, distro?.id, { shareDir: systemShareDir, etcDir: systemEtcDir });
    agentSkillsResult = discoverAgentSkills(fsImpl, env, distro?.id, { shareDir: systemShareDir });
    distroPluginsResult = discoverDistroPlugins(fsImpl, env, distro?.id, { shareDir: systemShareDir });

    for (const prefix of allProcSysPrefixes) {
      if (!safeExists(fsImpl, prefix)) continue;
      availableProcSysPaths.add(prefix);
      if (prefix.endsWith("/")) {
        const children = safeReaddirNames(fsImpl, prefix, 5);
        availableProcSys.push({
          path: prefix,
          kind: "dir",
          entries: Object.freeze(children),
        });
      } else {
        availableProcSys.push({
          path: prefix,
          kind: "file",
          entries: Object.freeze([]),
        });
      }
    }
  } else {
    agentDocsResult = discoverAgentDocs(fsImpl, env, "", { shareDir: systemShareDir, etcDir: systemEtcDir });
    agentSkillsResult = discoverAgentSkills(fsImpl, env, "", { shareDir: systemShareDir });
  }

  const desktop = Object.freeze(detectDesktop(osName, env));
  const runtimeTraits = detectRuntimeTraits(fsImpl, osName, env, distro);
  const installedSet = new Set(installedAllowlistedCli);
  const subsystems = Object.freeze(
    detectSubsystems({
      osName,
      distro,
      desktop,
      installedSet,
      availableProcSysPaths,
    }),
  );

  const partialInfo = {
    platform: osName,
    arch: archName,
    distro: distro ? Object.freeze(distro) : null,
    desktop,
    runtimeTraits,
    subsystems,
  };
  const guidanceProfileIds = resolveHostGuidance(partialInfo).matchedIds;

  const info = Object.freeze({
    platform: osName,
    arch: archName,
    kernelRelease,
    distro: partialInfo.distro,
    desktop,
    runtimeTraits,
    guidanceProfileIds,
    allowlistedCli,
    installedAllowlistedCli: Object.freeze(installedAllowlistedCli),
    procSysPrefixes: allProcSysPrefixes,
    availableProcSys: Object.freeze(availableProcSys.map((e) => Object.freeze(e))),
    distroCli: Object.freeze(distroCli.items),
    distroCliTotal: distroCli.total,
    userBinCli: Object.freeze(userBinCli.items),
    userBinCliTotal: userBinCli.total,
    xdgStateNamespaces: Object.freeze(xdgStateNamespaces),
    xdgConfigNamespaces: Object.freeze(xdgConfigNamespaces),
    agentDocs: Object.freeze(agentDocsResult.publicDocs),
    agentSkills: Object.freeze(agentSkillsResult.publicSkills),
    distroPlugins: Object.freeze(distroPluginsResult.publicPlugins),
    subsystems,
  });

  ENV_INTERNALS.set(info, {
    fsImpl,
    xdgStateDir,
    allCliEntries: [...distroCli.entries, ...userBinCli.entries],
    agentDocs: agentDocsResult.internalDocs,
    agentSkills: agentSkillsResult.internalSkills,
    distroPlugins: distroPluginsResult.internalPlugins,
  });

  if (isDefaultCall) {
    cachedDefaultEnv = info;
  }
  return info;
}

export function gatherHostContextForPrompt(query, envInfo = null) {
  const info = envInfo || probeHostEnvironment();
  const internal = ENV_INTERNALS.get(info);
  if (!internal) {
    return {
      agentDocs: [],
      matchedSkills: [],
      matchedPlugins: [],
      matchedClis: [],
      matchedStateSchemas: [],
    };
  }
  const { fsImpl, xdgStateDir, allCliEntries, agentDocs, agentSkills, distroPlugins } = internal;
  const queryTokens = tokenizeQuery(query);
  const distroId = String(info.distro?.id || "").trim().toLowerCase();

  // 1. Agent instructions (AGENTS.md / CLAUDE.md)
  const docOut = [];
  for (const doc of agentDocs) {
    if (docOut.length >= 2) break;
    const isShortCore = doc.label === "~/.agents/AGENTS.md" || (distroId && doc.label.includes(`/${distroId}/`));
    if (isShortCore) {
      const excerpt = capUtf8Text(doc.text.replace(/<!--[\s\S]*?-->/g, "").trim(), 240);
      if (excerpt) docOut.push({ label: doc.label, excerpt });
    } else if (queryTokens.length && countTokenMatches(doc.text, queryTokens) >= 2) {
      const excerpt = selectRelevantMarkdownExcerpt(doc.text, queryTokens, { maxChars: 240, maxSections: 1 });
      if (excerpt) docOut.push({ label: doc.label, excerpt });
    }
  }

  const refClis = new Set();
  const pluginRefClis = new Set();
  const refStatePaths = new Set();

  // 2. Relevant host skills (SKILL.md + matching sibling *.md guides)
  const scoredSkills = agentSkills
    .map((skill) => {
      const base =
        countTokenMatches(skill.name, queryTokens) * 5 +
        countTokenMatches(skill.description, queryTokens) * 2 +
        countTokenMatches(skill.guides.join(" "), queryTokens);
      const distroBoost = distroId && skill.name.toLowerCase() === distroId && queryTokens.length ? 3 : 0;
      return { skill, score: base + distroBoost };
    })
    .filter((s) => s.score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);

  const matchedSkills = [];
  for (const { skill } of scoredSkills) {
    const rawSkill = safeReadUtf8Capped(fsImpl, skill.skillPath, MAX_DOC_READ_BYTES);
    const excerpt = selectRelevantMarkdownExcerpt(rawSkill, queryTokens, { maxChars: 380, maxSections: 1 });
    const refs = extractCrossReferences(rawSkill);
    for (const c of refs.clis) refClis.add(c);
    for (const p of refs.statePaths) refStatePaths.add(p);

    const matchedGuides = [];
    if (queryTokens.length && skill.guides.length) {
      const guideScored = skill.guides
        .map((guideName) => {
          const guidePath = path.join(skill.dir, guideName);
          const rawGuide = safeReadUtf8Capped(fsImpl, guidePath, MAX_DOC_READ_BYTES);
          const nameHits = countTokenMatches(guideName.replace(/\.md$/i, ""), queryTokens);
          const bodyHits = countTokenMatches(rawGuide.slice(0, 4096), queryTokens);
          return { guideName, rawGuide, nameHits, bodyHits, score: nameHits * 4 + bodyHits };
        })
        .filter((g) => g.nameHits >= 1 || g.bodyHits >= 2)
        .sort((a, b) => b.score - a.score)
        .slice(0, 1);
      for (const g of guideScored) {
        const gExcerpt = selectRelevantMarkdownExcerpt(g.rawGuide, queryTokens, { maxChars: 300, maxSections: 1 });
        if (gExcerpt) {
          matchedGuides.push({ name: g.guideName, excerpt: gExcerpt });
          const gRefs = extractCrossReferences(gExcerpt);
          for (const c of gRefs.clis) refClis.add(c);
          for (const p of gRefs.statePaths) refStatePaths.add(p);
        }
      }
    }

    matchedSkills.push({
      name: skill.name,
      excerpt,
      guides: matchedGuides,
    });
  }

  // 3. Relevant distro plugins (manifest.json + README.md)
  const scoredPlugins = distroPlugins
    .map((plugin) => {
      const metaText = `${plugin.id} ${plugin.name} ${plugin.aliases.join(" ")}`;
      let readmeHead = "";
      if (plugin.readmePath) {
        readmeHead = safeReadUtf8Capped(fsImpl, plugin.readmePath, 2048);
      }
      const score =
        countTokenMatches(metaText, queryTokens) * 5 +
        countTokenMatches(`${plugin.description} ${plugin.category}`, queryTokens) * 3 +
        countTokenMatches(plugin.defaultKeys.join(" "), queryTokens) * 2 +
        countTokenMatches(readmeHead, queryTokens);
      return { plugin, score };
    })
    .filter((p) => p.score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);

  const matchedPlugins = [];
  for (const { plugin } of scoredPlugins) {
    let readmeExcerpt = "";
    if (plugin.readmePath) {
      const rawReadme = safeReadUtf8Capped(fsImpl, plugin.readmePath, MAX_DOC_READ_BYTES);
      readmeExcerpt = selectRelevantMarkdownExcerpt(rawReadme, queryTokens, {
        maxChars: 520,
        maxSections: 2,
        alwaysIncludeIntro: true,
      });
      const pRefs = extractCrossReferences(readmeExcerpt);
      for (const c of pRefs.clis) pluginRefClis.add(c);
      for (const p of pRefs.statePaths) refStatePaths.add(p);
      // Also scan full README specifically for backticked distro/user CLI names & state paths
      const fullRefs = extractCrossReferences(rawReadme);
      for (const c of fullRefs.clis) {
        if (distroId && c.startsWith(`${distroId}-`)) pluginRefClis.add(c);
      }
      for (const p of fullRefs.statePaths) refStatePaths.add(p);
    }
    matchedPlugins.push({
      id: plugin.id,
      name: plugin.name,
      description: plugin.description,
      defaultKeys: plugin.defaultKeys,
      readmeExcerpt,
    });
  }

  // 4. Score ALL indexed distro + user CLIs against query tokens + cross-references
  const seenCliNames = new Set();
  const scoredClis = [];
  for (const entry of allCliEntries) {
    const lowerName = entry.name.toLowerCase();
    if (seenCliNames.has(lowerName)) continue;
    seenCliNames.add(lowerName);
    const nameTokens = entry.name.replace(new RegExp(`^${distroId}-`), "");
    let score = countTokenMatches(nameTokens, queryTokens) * 3;
    if (pluginRefClis.has(lowerName)) score += 8;
    else if (refClis.has(lowerName)) score += 4;
    // Slight bonus for structured list/status/prompt/query subcommands
    if (score > 0 && /(?:list|status|prompt|state|info|get|read|query|show|dump)$/i.test(lowerName)) {
      score += 2;
    }
    if (score > 0) scoredClis.push({ entry, score });
  }
  scoredClis.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));

  const matchedClis = [];
  for (const { entry } of scoredClis) {
    if (matchedClis.length >= 8) break;
    const header = inspectCliScriptHeader(fsImpl, entry.fullPath);
    if (header) {
      matchedClis.push({ name: entry.name, header });
    }
  }

  // 5. Inspect non-sensitive matching XDG_STATE_HOME subdirs (filenames + top-level JSON keys ONLY, zero values!)
  const matchedStateSchemas = [];
  if (xdgStateDir && safeExists(fsImpl, xdgStateDir)) {
    const candidateRelDirs = [];
    const seenRel = new Set();
    const addCandidate = (rel) => {
      const clean = String(rel || "").replace(/^\/+|\/+$/g, "");
      if (!clean || clean.includes("..") || isSensitivePath(clean) || seenRel.has(clean)) return;
      seenRel.add(clean);
      candidateRelDirs.push(clean);
    };

    for (const refPath of refStatePaths) {
      addCandidate(refPath);
    }
    for (const ns of info.xdgStateNamespaces || []) {
      if (countTokenMatches(ns, queryTokens) > 0) {
        addCandidate(ns);
      }
    }

    for (const rel of candidateRelDirs) {
      if (matchedStateSchemas.length >= 3) break;
      const absDir = path.join(xdgStateDir, rel);
      if (!safeExists(fsImpl, absDir)) continue;
      let st;
      try {
        st = fsImpl.statSync(absDir);
        if (!st.isDirectory()) continue;
      } catch {
        continue;
      }
      const entries = safeReaddirEntries(fsImpl, absDir)
        .filter((e) => !e.name.startsWith(".") && !SENSITIVE_NAME_RE.test(e.name))
        .sort((a, b) => a.name.localeCompare(b.name));
      const files = entries.filter((e) => !e.isDir).map((e) => e.name).slice(0, 12);
      const subdirs = entries.filter((e) => e.isDir).map((e) => `${e.name}/`).slice(0, 8);
      const jsonSchemas = [];
      for (const fileName of files) {
        if (jsonSchemas.length >= 4) break;
        if (!fileName.toLowerCase().endsWith(".json")) continue;
        const absFile = path.join(absDir, fileName);
        try {
          const fst = fsImpl.statSync(absFile);
          if (!fst.isFile() || fst.size > MAX_JSON_SCHEMA_BYTES) continue;
          const raw = safeReadUtf8Capped(fsImpl, absFile, MAX_JSON_SCHEMA_BYTES);
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            const keys = Object.keys(parsed).filter((k) => !SENSITIVE_NAME_RE.test(k)).slice(0, 16);
            if (keys.length) jsonSchemas.push({ file: fileName, keys });
          } else if (Array.isArray(parsed) && parsed[0] && typeof parsed[0] === "object" && !Array.isArray(parsed[0])) {
            const keys = Object.keys(parsed[0]).filter((k) => !SENSITIVE_NAME_RE.test(k)).slice(0, 16);
            if (keys.length) jsonSchemas.push({ file: fileName, keys: [`[].{${keys.join(",")}}`] });
          }
        } catch {}
      }
      if (files.length || subdirs.length) {
        matchedStateSchemas.push({ relDir: rel, subdirs, files, jsonSchemas });
      }
    }
  }

  return {
    agentDocs: docOut,
    matchedSkills,
    matchedPlugins,
    matchedClis,
    matchedStateSchemas,
  };
}

function trimmedQueryHint(query) {
  return Boolean(String(query || "").trim());
}

export function formatHostEnvironmentForPrompt(envInfo, { query = "", maxChars } = {}) {
  const info = envInfo || probeHostEnvironment();
  const lines = [];
  const distroLabel = info.distro?.prettyName
    ? `${info.distro.prettyName}${info.distro.versionId ? ` ${info.distro.versionId}` : ""}${info.distro.idLike ? ` (like ${info.distro.idLike})` : ""}`
    : null;
  const osParts = [`${info.platform}/${info.arch}`];
  if (distroLabel) osParts.push(distroLabel);
  if (info.desktop?.compositor && info.desktop.compositor !== "unknown") {
    osParts.push(`${info.desktop.compositor} (${info.desktop.sessionType})`);
  }
  lines.push(`- Host OS: ${osParts.join(" · ")}`);

  if (info.installedAllowlistedCli?.length) {
    lines.push(`- Installed allowlisted CLIs (ctx.runAllowlistedCli): ${info.installedAllowlistedCli.join(", ")}`);
  } else {
    lines.push("- Installed allowlisted CLIs (ctx.runAllowlistedCli): (none detected in PATH)");
  }

  if (info.availableProcSys?.length) {
    const nodes = info.availableProcSys.slice(0, 12).map((n) =>
      n.kind === "dir" && n.entries?.length
        ? `${n.path} (${n.entries.slice(0, 2).join(", ")}${n.entries.length > 2 ? ", ..." : ""})`
        : n.path,
    );
    lines.push(`- Available /proc & /sys nodes (ctx.readProcSys): ${nodes.join(", ")}`);
  }

  if (info.xdgStateNamespaces?.length) {
    const shown = info.xdgStateNamespaces.slice(0, trimmedQueryHint(query) ? 10 : 16);
    const more = info.xdgStateNamespaces.length > shown.length ? `, ... (+${info.xdgStateNamespaces.length - shown.length} more)` : "";
    lines.push(`- XDG state namespaces (read-only via ctx.xdgState): ${shown.join(", ")}${more}`);
  }

  if (info.distroCli?.length) {
    const shown = info.distroCli.slice(0, trimmedQueryHint(query) ? 8 : 16);
    const suffix = info.distroCliTotal > shown.length ? `, ... (+${info.distroCliTotal - shown.length} more)` : "";
    lines.push(`- Discovered distro CLIs (requestedCli + ctx.runApprovedCli): ${shown.join(", ")}${suffix}`);
  }

  if (info.userBinCli?.length) {
    const shown = info.userBinCli.slice(0, trimmedQueryHint(query) ? 8 : 16);
    const suffix = info.userBinCliTotal > shown.length ? `, ... (+${info.userBinCliTotal - shown.length} more)` : "";
    lines.push(`- Discovered user CLIs (~/.local/bin, requestedCli + ctx.runApprovedCli): ${shown.join(", ")}${suffix}`);
  }

  if (info.agentDocs?.length || info.agentSkills?.length || info.distroPlugins?.length) {
    const docSummary = info.agentDocs?.length ? `${info.agentDocs.length} AGENTS.md/doc(s)` : null;
    const skillSummary = info.agentSkills?.length
      ? `${info.agentSkills.length} skill(s) [${info.agentSkills.slice(0, 6).map((s) => s.name).join(", ")}${info.agentSkills.length > 6 ? ", ..." : ""}]`
      : null;
    const pluginSummary = info.distroPlugins?.length ? `${info.distroPlugins.length} system plugin(s)` : null;
    lines.push(`- Discovered host docs: ${[docSummary, skillSummary, pluginSummary].filter(Boolean).join(", ")}`);
  }

  if (info.subsystems?.length) {
    lines.push(`- Detected subsystems: ${info.subsystems.join(", ")}`);
  }

  const trimmedQuery = String(query || "").trim();
  const guidanceText = formatHostGuidanceForPrompt(info, {
    query: trimmedQuery,
    maxChars: trimmedQuery ? 1600 : 700,
  });
  if (guidanceText) {
    lines.push("", "Platform & Architecture Guidance:", guidanceText);
  }

  if (trimmedQuery) {
    const ctx = gatherHostContextForPrompt(trimmedQuery, info);

    if (ctx.agentDocs.length) {
      lines.push("", "Host Agent Instructions (AGENTS.md, redacted):");
      for (const d of ctx.agentDocs) {
        lines.push(`- ${d.label}: ${d.excerpt.replace(/\s*\n\s*/g, " | ")}`);
      }
    }

    if (ctx.matchedSkills.length) {
      lines.push("", "Relevant Host Skills:");
      for (const s of ctx.matchedSkills) {
        lines.push(`- [${s.name}]: ${s.excerpt.replace(/\s*\n\s*/g, " | ")}`);
        for (const g of s.guides) {
          lines.push(`  * (${g.name}): ${g.excerpt.replace(/\s*\n\s*/g, " | ")}`);
        }
      }
    }

    if (ctx.matchedPlugins.length) {
      lines.push("", "Relevant System Plugins/Docs:");
      for (const p of ctx.matchedPlugins) {
        const keyNote = p.defaultKeys?.length ? ` keys=[${p.defaultKeys.slice(0, 8).join(", ")}]` : "";
        lines.push(`- [${p.name} (${p.id})]${keyNote}: ${p.description || ""}`);
        if (p.readmeExcerpt) {
          lines.push(`  ${p.readmeExcerpt.replace(/\s*\n\s*/g, " | ")}`);
        }
      }
    }

    if (ctx.matchedClis.length) {
      lines.push("", "Matched CLI Usage (read-only script headers — use exact flags/subcommands):");
      for (const c of ctx.matchedClis) {
        lines.push(`- ${c.name}: ${c.header}`);
      }
    }

    if (ctx.matchedStateSchemas.length) {
      lines.push("", "Matching XDG State Files & Top-Level JSON Keys (zero values leaked):");
      for (const st of ctx.matchedStateSchemas) {
        const parts = [];
        if (st.subdirs.length) parts.push(`dirs=[${st.subdirs.join(", ")}]`);
        if (st.files.length) parts.push(`files=[${st.files.join(", ")}]`);
        if (st.jsonSchemas.length) {
          parts.push(
            `schemas=${st.jsonSchemas.map((js) => `${js.file}{${js.keys.join(",")}}`).join("; ")}`,
          );
        }
        lines.push(`- ${st.relDir}/: ${parts.join(" · ")}`);
      }
    }
  }

  const limit = Number.isFinite(maxChars) ? maxChars : (trimmedQuery ? 8400 : 3000);
  const out = lines.join("\n");
  return out.length > limit ? `${out.slice(0, Math.max(0, limit - 3))}...` : out;
}
