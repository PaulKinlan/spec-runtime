import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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

let cachedDefaultEnv = null;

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
    dirs.push("/usr/bin", "/usr/local/bin");
    if (home) dirs.push(path.posix.join(home, ".local", "bin"));
  }
  return [...new Set(dirs)];
}

function discoverDistroCli(fsImpl, distroId, blockedSet) {
  const cleanId = String(distroId || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  if (!cleanId) return { items: [], total: 0 };
  const prefix = `${cleanId}-`;
  const dirs = [
    "/usr/bin",
    "/usr/local/bin",
    path.posix.join("/usr/share", cleanId, "bin"),
  ];
  const found = new Set();
  for (const dir of dirs) {
    for (const entry of safeReaddirEntries(fsImpl, dir)) {
      const name = entry.name;
      if (!name.startsWith(prefix) || name.startsWith(".")) continue;
      if (blockedSet.has(name.toLowerCase())) continue;
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) continue;
      if (isExecutableFile(fsImpl, path.join(dir, name))) {
        found.add(name);
      }
    }
  }
  const sorted = [...found].sort();
  return { items: sorted.slice(0, MAX_DISTRO_CLI), total: sorted.length };
}

function discoverUserBinCli(fsImpl, env, blockedSet) {
  const home = String(env?.HOME || "").trim();
  if (!home) return { items: [], total: 0 };
  const localBin = path.join(home, ".local", "bin");
  if (!safeExists(fsImpl, localBin)) return { items: [], total: 0 };
  const found = new Set();
  for (const entry of safeReaddirEntries(fsImpl, localBin)) {
    const name = entry.name;
    if (name.startsWith(".")) continue;
    if (blockedSet.has(name.toLowerCase())) continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) continue;
    if (isExecutableFile(fsImpl, path.join(localBin, name))) {
      found.add(name);
    }
  }
  const sorted = [...found].sort();
  return { items: sorted.slice(0, MAX_USER_CLI), total: sorted.length };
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
  const waylandDisplay = String(env?.WAYLAND_DISPLAY || "").trim();
  const x11Display = String(env?.DISPLAY || "").trim();

  let compositor = xdgCurrentDesktop || "unknown";
  if (hasHyprland || /hyprland/i.test(xdgCurrentDesktop)) compositor = "Hyprland";
  else if (hasSway || /sway/i.test(xdgCurrentDesktop)) compositor = "sway";
  else if (/gnome/i.test(xdgCurrentDesktop)) compositor = "mutter";
  else if (/kde|plasma/i.test(xdgCurrentDesktop)) compositor = "kwin";

  const sessionType = waylandDisplay
    ? "wayland"
    : x11Display
      ? "x11"
      : "headless";

  return {
    compositor,
    sessionType,
    xdgCurrentDesktop: xdgCurrentDesktop || (hasHyprland ? "Hyprland" : hasSway ? "sway" : "unknown"),
  };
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
    blockedCliBins === DEFAULT_BLOCKED_CLI_BINS;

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
  let distroCli = { items: [], total: 0 };
  let userBinCli = { items: [], total: 0 };
  let xdgStateNamespaces = [];
  let xdgConfigNamespaces = [];
  const availableProcSys = [];
  const availableProcSysPaths = new Set();

  if (osName === "linux") {
    try {
      if (safeExists(fsImpl, "/etc/os-release")) {
        const text = fsImpl.readFileSync("/etc/os-release", "utf8");
        distro = parseOsRelease(text);
      }
    } catch {
      distro = null;
    }

    if (distro?.id) {
      distroCli = discoverDistroCli(fsImpl, distro.id, blockedSet);
    }
    userBinCli = discoverUserBinCli(fsImpl, env, blockedSet);

    const home = String(env?.HOME || "").trim();
    const xdgStateDir = String(env?.XDG_STATE_HOME || (home ? path.join(home, ".local", "state") : "")).trim();
    const xdgConfigDir = String(env?.XDG_CONFIG_HOME || (home ? path.join(home, ".config") : "")).trim();
    xdgStateNamespaces = discoverXdgNamespaces(fsImpl, xdgStateDir, { maxItems: MAX_STATE_NAMESPACES });
    xdgConfigNamespaces = discoverXdgNamespaces(fsImpl, xdgConfigDir, { maxItems: MAX_CONFIG_NAMESPACES });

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
  }

  const desktop = Object.freeze(detectDesktop(osName, env));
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

  const info = Object.freeze({
    platform: osName,
    arch: archName,
    kernelRelease,
    distro: distro ? Object.freeze(distro) : null,
    desktop,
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
    subsystems,
  });

  if (isDefaultCall) {
    cachedDefaultEnv = info;
  }
  return info;
}

export function formatHostEnvironmentForPrompt(envInfo) {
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
    const shown = info.xdgStateNamespaces.slice(0, 16);
    const more = info.xdgStateNamespaces.length > shown.length ? `, ... (+${info.xdgStateNamespaces.length - shown.length} more)` : "";
    lines.push(`- XDG state namespaces (read-only via ctx.xdgState): ${shown.join(", ")}${more}`);
  }

  if (info.distroCli?.length) {
    const shown = info.distroCli.slice(0, 16);
    const suffix = info.distroCliTotal > shown.length ? `, ... (+${info.distroCliTotal - shown.length} more)` : "";
    lines.push(`- Discovered distro CLIs (requestedCli + ctx.runApprovedCli): ${shown.join(", ")}${suffix}`);
  }

  if (info.userBinCli?.length) {
    const shown = info.userBinCli.slice(0, 16);
    const suffix = info.userBinCliTotal > shown.length ? `, ... (+${info.userBinCliTotal - shown.length} more)` : "";
    lines.push(`- Discovered user CLIs (~/.local/bin, requestedCli + ctx.runApprovedCli): ${shown.join(", ")}${suffix}`);
  }

  if (info.subsystems?.length) {
    lines.push(`- Detected subsystems: ${info.subsystems.join(", ")}`);
  }

  const out = lines.join("\n");
  return out.length > 2200 ? `${out.slice(0, 2197)}...` : out;
}
