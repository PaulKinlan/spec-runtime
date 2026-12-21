import { execFile } from "node:child_process";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { probeHostEnvironment } from "./host-environment.js";

const execFileAsync = promisify(execFile);

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DEFAULT_RUNTIME_TRANSPORTS_DIR = path.join(PKG_ROOT, ".cache", "runtime-transports");

export const SAFE_CLI_ALLOWLIST = Object.freeze({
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

export const BLOCKED_CLI_BINS = Object.freeze([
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

export const ALLOWED_PROCSYS_PREFIXES = Object.freeze([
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

export const ALLOWED_DNS_RECORD_TYPES = Object.freeze(["A", "AAAA", "TXT", "MX"]);

const ALLOWED_DNS_RECORD_SET = new Set(ALLOWED_DNS_RECORD_TYPES);
const DNS_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const RAW_IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const DNS_CONTROL_OR_SPACE_RE = /[\x00-\x20\x7f]/;
const MAX_DNS_HOSTNAME_LEN = 253;
const MAX_DNS_TIMEOUT_MS = 3000;
const MAX_DNS_RECORDS = 32;

const BLOCKED_CLI_SET = new Set(BLOCKED_CLI_BINS.map((b) => b.toLowerCase()));
const MAX_CLI_TIMEOUT_MS = 3000;
const MAX_CLI_STDOUT_BYTES = 65_536;
const MAX_PROCSYS_BYTES = 16_384;
const MAX_STATE_BYTES = 256 * 1024;
const MAX_JAIL_FILE_BYTES = 256 * 1024;
const MAX_CLI_ARGS = 32;
const MAX_CLI_ARG_LEN = 512;
const MAX_CHALLENGE_LEN = 4096;
const SAFE_TRANSPORT_SEGMENT_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SAFE_BIN_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const FORBIDDEN_STATE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function makeCodedError(Ctor, code, message, extra = null) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  if (extra && typeof extra === "object") {
    Object.assign(err, extra);
  }
  return err;
}

function capUtf8Bytes(input, maxBytes) {
  const buf = Buffer.isBuffer(input)
    ? input
    : input instanceof Uint8Array
      ? Buffer.from(input.buffer, input.byteOffset, input.byteLength)
      : Buffer.from(String(input ?? ""), "utf8");
  if (buf.byteLength <= maxBytes) {
    return buf.toString("utf8");
  }
  return buf.subarray(0, maxBytes).toString("utf8");
}

function normalizeBinName(rawBin) {
  if (typeof rawBin !== "string") {
    throw makeCodedError(Error, "CliNotAllowed", "CLI binary name must be a string");
  }
  const trimmed = rawBin.trim();
  if (!trimmed || trimmed.includes("\0")) {
    throw makeCodedError(Error, "CliNotAllowed", "CLI binary name is empty or contains null bytes");
  }

  // Check basename first so paths like /bin/bash or C:\Windows\cmd.exe immediately hit blocklist.
  const baseSegment = trimmed.split(/[\\/]/).pop() || "";
  const strippedLower = baseSegment.toLowerCase().replace(/\.(?:exe|cmd|bat|com|sh)$/i, "");
  if (BLOCKED_CLI_SET.has(strippedLower) || BLOCKED_CLI_SET.has(baseSegment.toLowerCase())) {
    throw makeCodedError(Error, "CliNotAllowed", `Binary '${rawBin}' is explicitly blocked`);
  }

  if (trimmed.includes("/") || trimmed.includes("\\") || !SAFE_BIN_TOKEN_RE.test(trimmed)) {
    throw makeCodedError(Error, "CliNotAllowed", `Binary '${rawBin}' must be a plain allowlisted executable name`);
  }

  return trimmed;
}

function validateCliArgs(bin, argv) {
  if (!Array.isArray(argv)) {
    throw makeCodedError(Error, "CliNotAllowed", "CLI argv must be an array of strings");
  }
  if (argv.length > MAX_CLI_ARGS) {
    throw makeCodedError(Error, "CliNotAllowed", `CLI argv exceeds maximum ${MAX_CLI_ARGS} arguments`);
  }

  const cleanArgs = argv.map((arg) => {
    if (typeof arg !== "string") {
      throw makeCodedError(Error, "CliNotAllowed", "Every CLI argument must be a string");
    }
    if (arg.includes("\0") || arg.length > MAX_CLI_ARG_LEN) {
      throw makeCodedError(Error, "CliNotAllowed", "CLI argument contains null byte or exceeds length limit");
    }
    return arg;
  });

  const lowerBin = bin.toLowerCase();
  const first = cleanArgs[0] || "";
  const firstLower = first.toLowerCase();

  switch (lowerBin) {
    case "defaults": {
      if (firstLower !== "read" && firstLower !== "read-type") {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `defaults only permits 'read' or 'read-type' (got '${first || "<none>"}')`,
        );
      }
      break;
    }

    case "diskutil": {
      if (firstLower !== "info" && firstLower !== "list") {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `diskutil only permits 'info' or 'list' (got '${first || "<none>"}')`,
        );
      }
      break;
    }

    case "networksetup": {
      if (!/^-list[a-z0-9-]+$/i.test(first) && firstLower !== "-getinfo") {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `networksetup only permits '-list*' or '-getinfo' (got '${first || "<none>"}')`,
        );
      }
      break;
    }

    case "shortcuts": {
      if (firstLower !== "list") {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `shortcuts only permits read-only 'list' (got '${first || "<none>"}')`,
        );
      }
      break;
    }

    case "pmset": {
      if (firstLower !== "-g") {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `pmset only permits read-only '-g' queries (got '${first || "<none>"}')`,
        );
      }
      break;
    }

    case "sysctl": {
      for (const arg of cleanArgs) {
        if (arg === "-w" || arg.includes("=")) {
          throw makeCodedError(Error, "CliNotAllowed", "sysctl write operations are not permitted");
        }
      }
      break;
    }

    case "scutil": {
      const allowedScutil = new Set(["--nwi", "--dns", "--proxy", "--get"]);
      if (!allowedScutil.has(firstLower)) {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `scutil only permits read-only queries (--nwi, --dns, --proxy, --get); got '${first || "<none>"}'`,
        );
      }
      break;
    }

    case "pnputil": {
      const allowedPnp = new Set(["/enum-devices", "/enum-drivers", "/enum-classes", "/enum-interfaces"]);
      if (!allowedPnp.has(firstLower)) {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `pnputil only permits read-only /enum-* queries (got '${first || "<none>"}')`,
        );
      }
      break;
    }

    case "netsh": {
      const lowerArgs = cleanArgs.map((a) => a.toLowerCase());
      const forbiddenNetsh = new Set(["set", "add", "delete", "reset", "exec", "dump", "advfirewall"]);
      if (!lowerArgs.includes("show") || lowerArgs.some((a) => forbiddenNetsh.has(a))) {
        throw makeCodedError(Error, "CliNotAllowed", "netsh only permits read-only 'show' queries");
      }
      break;
    }

    case "timedatectl": {
      const allowedTimedate = new Set(["", "status", "show", "list-timezones"]);
      if (!allowedTimedate.has(firstLower)) {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `timedatectl only permits read-only status/show/list-timezones (got '${first}')`,
        );
      }
      break;
    }

    case "xdg-settings": {
      if (firstLower !== "get" && firstLower !== "check") {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `xdg-settings only permits 'get' or 'check' (got '${first || "<none>"}')`,
        );
      }
      break;
    }

    case "upower": {
      const allowedUpower = new Set(["-e", "--enumerate", "-i", "--show-info", "-d", "--dump", "--version"]);
      if (first && !allowedUpower.has(firstLower)) {
        throw makeCodedError(Error, "CliNotAllowed", `upower flag '${first}' is not allowlisted`);
      }
      break;
    }

    case "gdbus": {
      if (firstLower !== "introspect") {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `gdbus only permits read-only 'introspect' (got '${first || "<none>"}')`,
        );
      }
      break;
    }

    case "hyprctl": {
      let idx = 0;
      if (firstLower === "-j" || firstLower === "--json") idx = 1;
      const cmd = (cleanArgs[idx] || "").toLowerCase();
      const allowedHypr = new Set([
        "monitors",
        "workspaces",
        "activeworkspace",
        "activewindow",
        "clients",
        "devices",
        "version",
        "systeminfo",
        "layers",
        "splash",
        "binds",
      ]);
      if (!allowedHypr.has(cmd)) {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `hyprctl only permits read-only queries (${[...allowedHypr].join(", ")}); got '${cmd || "<none>"}'`,
        );
      }
      break;
    }

    case "bluetoothctl": {
      const allowedBt = new Set(["list", "show", "devices", "info", "version"]);
      if (!allowedBt.has(firstLower)) {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `bluetoothctl only permits read-only queries (${[...allowedBt].join(", ")}); got '${first || "<none>"}'`,
        );
      }
      break;
    }

    case "wpctl": {
      const allowedWp = new Set(["status", "inspect", "get-volume"]);
      if (!allowedWp.has(firstLower)) {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `wpctl only permits read-only queries (status, inspect, get-volume); got '${first || "<none>"}'`,
        );
      }
      break;
    }

    case "pactl": {
      const allowedPa = new Set([
        "info",
        "list",
        "stat",
        "get-default-sink",
        "get-default-source",
        "get-sink-volume",
        "get-sink-mute",
        "get-source-volume",
        "get-source-mute",
      ]);
      if (!allowedPa.has(firstLower)) {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `pactl only permits read-only queries; got '${first || "<none>"}'`,
        );
      }
      break;
    }

    case "loginctl": {
      const allowedLogin = new Set([
        "",
        "list-sessions",
        "show-session",
        "session-status",
        "list-seats",
        "show-seat",
      ]);
      if (!allowedLogin.has(firstLower)) {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `loginctl only permits read-only queries; got '${first}'`,
        );
      }
      break;
    }

    case "hostnamectl": {
      const allowedHostname = new Set(["", "status", "--json=short", "--json=pretty", "hostname"]);
      if (!allowedHostname.has(firstLower)) {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `hostnamectl only permits read-only queries; got '${first}'`,
        );
      }
      break;
    }

    case "localectl": {
      const allowedLocale = new Set(["", "status", "list-locales", "list-keymaps"]);
      if (!allowedLocale.has(firstLower)) {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `localectl only permits read-only queries; got '${first}'`,
        );
      }
      break;
    }

    case "brightnessctl": {
      const allowedFlags = new Set([
        "info",
        "i",
        "get",
        "g",
        "max",
        "m",
        "-l",
        "--list",
        "-m",
        "--machine-readable",
        "-c",
        "--class",
        "-d",
        "--device",
      ]);
      const valueFlags = new Set(["-c", "--class", "-d", "--device"]);
      for (let i = 0; i < cleanArgs.length; i += 1) {
        const token = cleanArgs[i];
        const lower = token.toLowerCase();
        if (!allowedFlags.has(lower)) {
          throw makeCodedError(
            Error,
            "CliNotAllowed",
            `brightnessctl only permits read-only queries; disallowed argument '${token}'`,
          );
        }
        if (valueFlags.has(lower)) {
          i += 1;
          if (i >= cleanArgs.length || cleanArgs[i].startsWith("-")) {
            throw makeCodedError(
              Error,
              "CliNotAllowed",
              `brightnessctl flag '${token}' requires a class/device name`,
            );
          }
        }
      }
      break;
    }

    case "nmcli": {
      const lowerArgs = cleanArgs.map((a) => a.toLowerCase());
      const forbiddenNm = new Set([
        "connect",
        "disconnect",
        "up",
        "down",
        "modify",
        "add",
        "delete",
        "set",
        "reload",
        "rescan",
        "on",
        "off",
        "wifi",
      ]);
      if (lowerArgs.some((a) => forbiddenNm.has(a))) {
        throw makeCodedError(Error, "CliNotAllowed", "nmcli only permits read-only status/show queries");
      }
      const allowedObjects = new Set(["general", "networking", "radio", "device"]);
      const allowedActions = new Set(["status", "show", "hostname", "permissions", "connectivity"]);
      const optWithVal = new Set(["-f", "--fields", "-g", "--get-values", "-c", "--colors"]);
      const optNoVal = new Set(["-t", "--terse", "-p", "--pretty", "-m", "--mode"]);
      let idx = 0;
      while (idx < cleanArgs.length) {
        const tok = cleanArgs[idx].toLowerCase();
        if (optNoVal.has(tok)) {
          idx += 1;
        } else if (optWithVal.has(tok)) {
          idx += 2;
        } else {
          break;
        }
      }
      const obj = (cleanArgs[idx] || "").toLowerCase();
      const act = (cleanArgs[idx + 1] || "").toLowerCase();
      if (!allowedObjects.has(obj) || (act && !allowedActions.has(act))) {
        throw makeCodedError(
          Error,
          "CliNotAllowed",
          `nmcli only permits read-only queries on general/networking/radio/device (got '${obj || "<none>"} ${act}')`,
        );
      }
      break;
    }

    case "lsblk": {
      const allowedNoVal = new Set(["-J", "--json", "-d", "--nodeps", "-b", "--bytes", "-n", "--noheadings", "-p", "--paths", "-l", "--list", "-f", "--fs", "-a", "--all"]);
      const allowedWithVal = new Set(["-o", "--output"]);
      for (let i = 0; i < cleanArgs.length; i += 1) {
        const tok = cleanArgs[i];
        if (allowedNoVal.has(tok)) continue;
        if (allowedWithVal.has(tok)) {
          i += 1;
          if (i >= cleanArgs.length || !/^[A-Za-z0-9_,+-]+$/.test(cleanArgs[i])) {
            throw makeCodedError(Error, "CliNotAllowed", `lsblk flag '${tok}' requires a valid column list`);
          }
          continue;
        }
        if (tok.startsWith("--output=") && /^--output=[A-Za-z0-9_,+-]+$/.test(tok)) continue;
        throw makeCodedError(Error, "CliNotAllowed", `lsblk argument '${tok}' is not allowlisted`);
      }
      break;
    }

    case "df": {
      const allowedNoVal = new Set(["-h", "-k", "-m", "-B1", "-P", "-T", "-l", "/"]);
      const allowedWithVal = new Set(["-x", "-t"]);
      for (let i = 0; i < cleanArgs.length; i += 1) {
        const tok = cleanArgs[i];
        if (allowedNoVal.has(tok)) continue;
        if (tok.startsWith("--output=") && /^--output=[A-Za-z0-9_,]+$/.test(tok)) continue;
        if (allowedWithVal.has(tok)) {
          i += 1;
          if (i >= cleanArgs.length || !/^[A-Za-z0-9._-]+$/.test(cleanArgs[i])) {
            throw makeCodedError(Error, "CliNotAllowed", `df flag '${tok}' requires a valid filesystem type`);
          }
          continue;
        }
        throw makeCodedError(Error, "CliNotAllowed", `df argument '${tok}' is not allowlisted`);
      }
      break;
    }

    case "lspci":
    case "lsusb":
    case "sensors": {
      const allowedNoVal = new Set(["-j", "-u", "-f", "-v", "-vv", "-mm", "-nn", "-k", "-t", "-h", "--version"]);
      const allowedWithVal = new Set(["-s", "-d"]);
      for (let i = 0; i < cleanArgs.length; i += 1) {
        const tok = cleanArgs[i];
        if (allowedNoVal.has(tok)) continue;
        if (allowedWithVal.has(tok)) {
          i += 1;
          if (i >= cleanArgs.length || !/^[A-Fa-f0-9:./-]+$/.test(cleanArgs[i])) {
            throw makeCodedError(Error, "CliNotAllowed", `${lowerBin} flag '${tok}' requires a valid filter`);
          }
          continue;
        }
        if (tok === "-w" || tok === "--write" || tok.startsWith(">")) {
          throw makeCodedError(Error, "CliNotAllowed", `${lowerBin} write operations are not permitted`);
        }
        throw makeCodedError(Error, "CliNotAllowed", `${lowerBin} argument '${tok}' is not allowlisted`);
      }
      break;
    }

    default:
      break;
  }

  return cleanArgs;
}

function assertValidTransportSegment(rawName) {
  const clean = typeof rawName === "string" ? rawName.trim() : "";
  if (!SAFE_TRANSPORT_SEGMENT_RE.test(clean)) {
    throw makeCodedError(
      Error,
      "PathEscapeError",
      `Invalid transportName '${String(rawName)}': must match /^[a-z0-9][a-z0-9-]{0,63}$/`,
    );
  }
  return clean;
}

function isWithinDir(parentDir, targetPath) {
  const rel = path.relative(parentDir, targetPath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function assertNoSymlinkEscape(jailRoot, targetPath) {
  const realRoot = fs.realpathSync(jailRoot);
  const rel = path.relative(jailRoot, targetPath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw makeCodedError(Error, "PathEscapeError", "Target path escapes jail root");
  }

  const parts = rel.split(path.sep).filter(Boolean);
  let cursor = jailRoot;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    if (!fs.existsSync(cursor)) {
      // Check even broken symlinks via lstatSync
      try {
        const st = fs.lstatSync(cursor);
        if (st.isSymbolicLink()) {
          throw makeCodedError(Error, "PathEscapeError", `Symlink '${part}' is not permitted inside jailFs`);
        }
      } catch (err) {
        if (err?.code === "PathEscapeError") throw err;
      }
      break;
    }
    const st = fs.lstatSync(cursor);
    if (st.isSymbolicLink()) {
      const resolved = fs.realpathSync(cursor);
      if (resolved !== realRoot && !isWithinDir(realRoot, resolved)) {
        throw makeCodedError(Error, "PathEscapeError", `Symlink '${part}' escapes jailFs directory`);
      }
      throw makeCodedError(Error, "PathEscapeError", `Symlink '${part}' is not permitted inside jailFs`);
    }
  }
}

export function redactNetworkPii(text) {
  let out = String(text ?? "");
  if (!out) return "";

  // 1. Redact labeled SSID / BSSID / Wi-Fi network names first.
  out = out.replace(
    /\b(B?SSID|AirPort\s+Network|Current\s+Wi-?Fi\s+Network|Wi-?Fi\s+Network|Network\s+Name)\s*([:=])\s*("[^"\r\n]*"|'[^'\r\n]*'|[^\r\n,;]+)/gi,
    (_m, label, sep) => `${label}${sep} [REDACTED_SSID]`,
  );

  // 2. Redact 6-octet MAC / BSSID addresses before IPv6 so colon-separated MACs match cleanly.
  out = out.replace(/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, "[REDACTED_MAC]");

  // 3. Redact IPv4 addresses (with optional CIDR prefix).
  out = out.replace(
    /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\/(?:3[0-2]|[12]?\d))?\b/g,
    "[REDACTED_IPV4]",
  );

  // 4. Redact full and compressed IPv6 addresses (including optional zone IDs like %en0 and CIDR).
  // Require either a :: compression marker or at least 4 colon-separated hex groups so HH:MM:SS timestamps stay intact.
  out = out.replace(
    /(?<![A-Za-z0-9:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,7}:|:(?::[0-9a-f]{1,4}){1,7}|(?:[0-9a-f]{1,4}:){1,6}:[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,5}(?::[0-9a-f]{1,4}){1,2}|(?:[0-9a-f]{1,4}:){1,4}(?::[0-9a-f]{1,4}){1,3}|(?:[0-9a-f]{1,4}:){1,3}(?::[0-9a-f]{1,4}){1,4}|(?:[0-9a-f]{1,4}:){1,2}(?::[0-9a-f]{1,4}){1,5}|[0-9a-f]{1,4}:(?::[0-9a-f]{1,4}){1,6}|::)(?:%[A-Za-z0-9._-]+)?(?:\/(?:12[0-8]|1[01]\d|[1-9]?\d))?(?![A-Za-z0-9:])/gi,
    "[REDACTED_IPV6]",
  );

  return out;
}

const SENSITIVE_STATE_SEGMENT_RE = /(?:token|secret|key|auth|cred|cookie|password|oauth|session|private|\.env|agent-accounts)/i;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const MAX_REQUESTED_CLI = 16;
const MAX_APPROVED_CLI_TIMEOUT_MS = 60_000;
const MAX_APPROVED_CLI_ARG_BYTES = 16_384;
const MAX_XDG_STATE_READ_BYTES = 32_768;
const MAX_XDG_STATE_LIST = 64;

export function validateRequestedCliList(bins) {
  if (bins === undefined || bins === null) return Object.freeze([]);
  if (!Array.isArray(bins)) {
    throw makeCodedError(TypeError, "CliNotAllowed", "requestedCli must be an array of executable names");
  }
  if (bins.length > MAX_REQUESTED_CLI) {
    throw makeCodedError(TypeError, "CliNotAllowed", `requestedCli exceeds maximum ${MAX_REQUESTED_CLI} binaries`);
  }
  const seen = new Set();
  const out = [];
  for (const raw of bins) {
    const clean = normalizeBinName(raw);
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return Object.freeze(out);
}

function resolveRealCliBinary(binName, { env = process.env, fsImpl = fs } = {}) {
  const home = String(env?.HOME || "").trim();
  const pathDirs = String(env?.PATH || "")
    .split(path.delimiter)
    .map((d) => d.trim())
    .filter(Boolean);
  const distroId = (() => {
    try {
      const id = String(probeHostEnvironment()?.distro?.id || "").trim().toLowerCase();
      return /^[a-z0-9_-]+$/.test(id) ? id : "";
    } catch {
      return "";
    }
  })();
  const dirs = [...new Set([
    ...(home ? [path.join(home, ".local", "bin"), path.join(home, ".nix-profile", "bin")] : []),
    "/usr/local/bin",
    "/usr/bin",
    "/run/current-system/sw/bin",
    ...(distroId ? [path.join("/usr/share", distroId, "bin")] : []),
    ...pathDirs,
  ])];
  const cleanHits = [];
  const shimHits = [];
  for (const dir of dirs) {
    if (dir.includes("/agent-accounts/bin")) continue;
    const candidate = path.join(dir, binName);
    try {
      const st = fsImpl.statSync(candidate);
      if (!st.isFile()) continue;
      if (typeof fsImpl.accessSync === "function") {
        fsImpl.accessSync(candidate, fs.constants.X_OK);
      }
      if (dir.includes("/mise/shims") && st.size < 4096) {
        try {
          const content = fsImpl.readFileSync(candidate, "utf8");
          const targetMatch = /\/mise\/installs\/[^\s"']+/g.exec(content);
          if (targetMatch && !fsImpl.existsSync(targetMatch[0])) continue;
        } catch {}
        shimHits.push(candidate);
      } else {
        cleanHits.push(candidate);
      }
    } catch {}
  }
  return cleanHits[0] || shimHits[0] || binName;
}

export function createHostPrimitiveContext({
  transportName = "host-transport",
  platform = process.platform,
  arch = process.arch,
  env = process.env,
  baseDir = DEFAULT_RUNTIME_TRANSPORTS_DIR,
  xdgStateDir = undefined,
  approvedCli = [],
  fsImpl = fs,
  execImpl = execFileAsync,
  readFileImpl = fs.promises.readFile,
  dnsImpl = dns,
  nowFn = () => Date.now(),
} = {}) {
  const safeName = assertValidTransportSegment(transportName);
  const osName = String(platform || process.platform);
  const archName = String(arch || process.arch);

  const validatedApprovedCli = validateRequestedCliList(approvedCli);
  const approvedCliSet = new Set(validatedApprovedCli);
  const probedEnv = osName === process.platform && env === process.env && fsImpl === fs
    ? probeHostEnvironment()
    : null;

  const platformInfo = Object.freeze({
    os: osName,
    arch: archName,
    isDarwin: osName === "darwin",
    isWin32: osName === "win32",
    isLinux: osName === "linux",
    distro: probedEnv?.distro || null,
    desktop: probedEnv?.desktop?.compositor || "unknown",
  });

  const hostInfo = Object.freeze({
    availableCli: Object.freeze([...(probedEnv?.installedAllowlistedCli || [])]),
    availableProcSys: Object.freeze([...(probedEnv?.availableProcSys || [])]),
    xdgStateNamespaces: Object.freeze([...(probedEnv?.xdgStateNamespaces || [])]),
    distroCli: Object.freeze([...(probedEnv?.distroCli || [])]),
    userBinCli: Object.freeze([...(probedEnv?.userBinCli || [])]),
    subsystems: Object.freeze([...(probedEnv?.subsystems || [])]),
  });

  const resolvedBaseDir = path.resolve(String(baseDir || DEFAULT_RUNTIME_TRANSPORTS_DIR));
  const transportRootDir = path.resolve(resolvedBaseDir, safeName);
  if (!isWithinDir(resolvedBaseDir, transportRootDir)) {
    throw makeCodedError(Error, "PathEscapeError", `Transport root escapes baseDir for '${safeName}'`);
  }
  const stateFilePath = path.join(transportRootDir, "state.json");
  const jailRootDir = path.join(transportRootDir, "files");
  const defaultHome = String(env?.HOME || "").trim() || os.homedir();
  const effectiveXdgStateRoot = path.resolve(
    String(
      xdgStateDir !== undefined
        ? xdgStateDir
        : env?.XDG_STATE_HOME || path.join(defaultHome, ".local", "state"),
    ),
  );

  // Closure-private per-origin P-256 ECDSA keypairs (private keys are never returned).
  const originKeys = new Map();
  // Closure-private cooldown tracking timestamps.
  const cooldownMap = new Map();

  async function runAllowlistedCli(bin, argv = [], opts = {}) {
    const cleanBin = normalizeBinName(bin);
    const osAllowlist = SAFE_CLI_ALLOWLIST[osName] || [];
    if (!osAllowlist.includes(cleanBin)) {
      throw makeCodedError(
        Error,
        "CliNotAllowed",
        `Binary '${cleanBin}' is not allowlisted for platform '${osName}'`,
      );
    }

    const cleanArgv = validateCliArgs(cleanBin, argv);
    const requestedTimeout = Number(opts?.timeoutMs ?? opts?.timeout ?? MAX_CLI_TIMEOUT_MS);
    const timeout = Number.isFinite(requestedTimeout)
      ? Math.max(50, Math.min(MAX_CLI_TIMEOUT_MS, requestedTimeout))
      : MAX_CLI_TIMEOUT_MS;

    const rawResult = await execImpl(cleanBin, cleanArgv, {
      timeout,
      maxBuffer: MAX_CLI_STDOUT_BYTES,
      shell: false,
      windowsHide: true,
    });

    const rawStdout = typeof rawResult === "string" ? rawResult : rawResult?.stdout ?? "";
    const rawStderr = typeof rawResult === "string" ? "" : rawResult?.stderr ?? "";

    return {
      ok: true,
      bin: cleanBin,
      argv: [...cleanArgv],
      stdout: capUtf8Bytes(rawStdout, MAX_CLI_STDOUT_BYTES),
      stderr: capUtf8Bytes(rawStderr, MAX_CLI_STDOUT_BYTES),
    };
  }

  async function readProcSys(filePath) {
    if (typeof filePath !== "string" || !filePath.trim()) {
      throw makeCodedError(Error, "PathEscapeError", "readProcSys requires a non-empty POSIX path");
    }
    if (filePath.includes("\0") || filePath.includes("\\")) {
      throw makeCodedError(Error, "PathEscapeError", `Disallowed characters in path '${filePath}'`);
    }
    const rawSegments = filePath.split("/");
    if (rawSegments.includes("..")) {
      throw makeCodedError(Error, "PathEscapeError", `Parent traversal '..' is forbidden in '${filePath}'`);
    }
    if (!filePath.startsWith("/")) {
      throw makeCodedError(Error, "PathEscapeError", `Path '${filePath}' must be an absolute /proc or /sys path`);
    }

    const canonical = path.posix.resolve(filePath);
    const allowed = ALLOWED_PROCSYS_PREFIXES.some((prefix) =>
      prefix.endsWith("/")
        ? canonical.startsWith(prefix) && canonical.length > prefix.length
        : canonical === prefix,
    );
    if (!allowed) {
      throw makeCodedError(
        Error,
        "PathEscapeError",
        `Path '${canonical}' is outside ALLOWED_PROCSYS_PREFIXES`,
      );
    }

    const content = await readFileImpl(canonical, "utf8");
    return capUtf8Bytes(content, MAX_PROCSYS_BYTES);
  }

  function loadStateObject() {
    if (!fs.existsSync(stateFilePath)) {
      return Object.create(null);
    }
    try {
      const raw = fs.readFileSync(stateFilePath, "utf8");
      const parsed = JSON.parse(raw);
      const out = Object.create(null);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (!FORBIDDEN_STATE_KEYS.has(k)) {
            out[k] = v;
          }
        }
      }
      return out;
    } catch {
      return Object.create(null);
    }
  }

  function saveStateObject(obj) {
    const plain = {};
    for (const [k, v] of Object.entries(obj)) {
      if (!FORBIDDEN_STATE_KEYS.has(k) && v !== undefined) {
        plain[k] = v;
      }
    }
    const serialized = JSON.stringify(plain, null, 2);
    const byteLen = Buffer.byteLength(serialized, "utf8");
    if (byteLen > MAX_STATE_BYTES) {
      throw makeCodedError(
        RangeError,
        "StateLimitExceeded",
        `State payload (${byteLen} bytes) exceeds 256KB cap (${MAX_STATE_BYTES} bytes)`,
      );
    }
    fs.mkdirSync(transportRootDir, { recursive: true });
    fs.writeFileSync(stateFilePath, serialized, "utf8");
  }

  const state = Object.freeze({
    get(key) {
      if (typeof key !== "string" || !key || FORBIDDEN_STATE_KEYS.has(key)) {
        return undefined;
      }
      const data = loadStateObject();
      if (!Object.prototype.hasOwnProperty.call(data, key)) return undefined;
      return JSON.parse(JSON.stringify(data[key]));
    },
    set(key, value) {
      if (typeof key !== "string" || !key.trim() || key.length > 128 || FORBIDDEN_STATE_KEYS.has(key)) {
        throw makeCodedError(TypeError, "InvalidStateKey", `Invalid state key '${String(key)}'`);
      }
      const normalized = value === undefined ? null : JSON.parse(JSON.stringify(value));
      const data = loadStateObject();
      data[key] = normalized;
      saveStateObject(data);
      return JSON.parse(JSON.stringify(normalized));
    },
    getAll() {
      const data = loadStateObject();
      return JSON.parse(JSON.stringify({ ...data }));
    },
  });

  function resolveJailedFilePath(rel) {
    if (typeof rel !== "string" || !rel.trim()) {
      throw makeCodedError(Error, "PathEscapeError", "jailFs path must be a non-empty relative path");
    }
    const trimmed = rel.trim();
    const normalizedPosix = trimmed.replace(/\\/g, "/");
    if (
      normalizedPosix.includes("\0") ||
      normalizedPosix.startsWith("/") ||
      /^[A-Za-z]:/.test(normalizedPosix) ||
      normalizedPosix.split("/").some((seg) => seg === "..")
    ) {
      throw makeCodedError(Error, "PathEscapeError", `Path '${rel}' escapes jailFs directory`);
    }

    fs.mkdirSync(jailRootDir, { recursive: true });
    const target = path.resolve(jailRootDir, normalizedPosix);
    if (!isWithinDir(jailRootDir, target)) {
      throw makeCodedError(Error, "PathEscapeError", `Resolved path '${rel}' escapes jailFs directory`);
    }
    assertNoSymlinkEscape(jailRootDir, target);
    const cleanRel = path.relative(jailRootDir, target).split(path.sep).join("/");
    return { target, cleanRel };
  }

  const jailFs = Object.freeze({
    list() {
      if (!fs.existsSync(jailRootDir)) return [];
      const realRoot = fs.realpathSync(jailRootDir);
      const out = [];
      const walk = (dir) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isSymbolicLink()) continue;
          if (entry.isDirectory()) {
            walk(full);
          } else if (entry.isFile()) {
            const resolved = fs.realpathSync(full);
            if (isWithinDir(realRoot, resolved)) {
              out.push(path.relative(jailRootDir, full).split(path.sep).join("/"));
            }
          }
        }
      };
      walk(jailRootDir);
      out.sort();
      return out;
    },
    readText(rel) {
      const { target } = resolveJailedFilePath(rel);
      const buf = fs.readFileSync(target);
      return capUtf8Bytes(buf, MAX_JAIL_FILE_BYTES);
    },
    writeText(rel, content) {
      const { target, cleanRel } = resolveJailedFilePath(rel);
      const text = String(content ?? "");
      const bytes = Buffer.byteLength(text, "utf8");
      if (bytes > MAX_JAIL_FILE_BYTES) {
        throw makeCodedError(
          RangeError,
          "FileTooLarge",
          `Content (${bytes} bytes) exceeds jailFs limit (${MAX_JAIL_FILE_BYTES} bytes)`,
        );
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      assertNoSymlinkEscape(jailRootDir, target);
      fs.writeFileSync(target, text, "utf8");
      return { path: cleanRel, bytes };
    },
  });

  function getOrCreateOriginKey(origin) {
    let entry = originKeys.get(origin);
    if (!entry) {
      const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
      const publicKeyJwk = publicKey.export({ format: "jwk" });
      const keyId = crypto
        .createHash("sha256")
        .update(`${safeName}:${origin}:${publicKeyJwk.x}:${publicKeyJwk.y}`)
        .digest("hex")
        .slice(0, 16);
      entry = {
        keyId,
        privateKey,
        publicKeyJwk: Object.freeze({
          kty: publicKeyJwk.kty,
          crv: publicKeyJwk.crv,
          x: publicKeyJwk.x,
          y: publicKeyJwk.y,
        }),
      };
      originKeys.set(origin, entry);
    }
    return entry;
  }

  const cryptoKit = Object.freeze({
    sha256Hex(text) {
      return crypto.createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
    },
    signOriginChallenge(origin, challenge) {
      const cleanOrigin = typeof origin === "string" ? origin.trim() : "";
      const cleanChallenge = typeof challenge === "string" ? challenge.trim() : "";
      if (!cleanOrigin) {
        throw makeCodedError(TypeError, "InvalidOrigin", "origin must be a non-empty string");
      }
      if (!cleanChallenge || cleanChallenge.length > MAX_CHALLENGE_LEN) {
        throw makeCodedError(
          TypeError,
          "InvalidChallenge",
          `challenge must be 1..${MAX_CHALLENGE_LEN} characters`,
        );
      }
      const entry = getOrCreateOriginKey(cleanOrigin);
      const signedAt = Number(nowFn());
      const payload = JSON.stringify({
        origin: cleanOrigin,
        challenge: cleanChallenge,
        keyId: entry.keyId,
        signedAt,
      });
      const signature = crypto
        .sign("sha256", Buffer.from(payload, "utf8"), {
          key: entry.privateKey,
          dsaEncoding: "der",
        })
        .toString("base64url");
      return {
        algorithm: "ES256",
        signatureFormat: "der",
        signatureEncoding: "base64url",
        keyId: entry.keyId,
        origin: cleanOrigin,
        payload,
        signature,
        publicKeyJwk: { ...entry.publicKeyJwk },
        signedAt,
      };
    },
  });

  function quantize(value, buckets) {
    if (!Array.isArray(buckets) || buckets.length === 0) {
      throw makeCodedError(TypeError, "InvalidBuckets", "quantize requires a non-empty numeric buckets array");
    }
    const finiteBuckets = buckets.map(Number).filter(Number.isFinite);
    if (finiteBuckets.length === 0) {
      throw makeCodedError(TypeError, "InvalidBuckets", "quantize buckets must contain at least one finite number");
    }
    const n = Number(value);
    if (!Number.isFinite(n)) {
      return finiteBuckets[0];
    }
    let best = finiteBuckets[0];
    let bestDist = Math.abs(n - best);
    for (let i = 1; i < finiteBuckets.length; i += 1) {
      const dist = Math.abs(n - finiteBuckets[i]);
      if (dist < bestDist) {
        bestDist = dist;
        best = finiteBuckets[i];
      }
    }
    return best;
  }

  function requireUserActivation(args) {
    if (args?.userActivation !== true) {
      throw makeCodedError(
        Error,
        "UserActivationRequired",
        "Operation requires transient user activation (args.userActivation === true)",
      );
    }
    return true;
  }

  function enforceCooldown(key, ms) {
    const cleanKey = typeof key === "string" && key.trim() ? key.trim() : "default";
    const cooldownMs = Number(ms);
    if (!Number.isFinite(cooldownMs) || cooldownMs < 0) {
      throw makeCodedError(TypeError, "InvalidCooldown", "cooldown ms must be a non-negative finite number");
    }
    const now = Number(nowFn());
    const prev = cooldownMap.get(cleanKey);
    if (prev !== undefined && now - prev < cooldownMs) {
      const retryAfterMs = Math.max(0, cooldownMs - (now - prev));
      throw makeCodedError(
        Error,
        "CooldownActive",
        `Cooldown active for '${cleanKey}'; retry after ${retryAfterMs}ms`,
        { retryAfterMs },
      );
    }
    cooldownMap.set(cleanKey, now);
    return { ok: true, key: cleanKey, cooldownMs, ts: now };
  }

  function validateDnsHostname(rawHostname) {
    if (typeof rawHostname !== "string" || !rawHostname) {
      throw makeCodedError(TypeError, "InvalidHostname", "hostname must be a non-empty string");
    }
    if (
      DNS_CONTROL_OR_SPACE_RE.test(rawHostname) ||
      rawHostname.includes("://") ||
      rawHostname.includes(":") ||
      rawHostname.includes("/") ||
      rawHostname.includes("\\")
    ) {
      throw makeCodedError(
        TypeError,
        "InvalidHostname",
        `Invalid hostname '${rawHostname}': URL schemes, IPv6 colons, whitespace, and control characters are forbidden`,
      );
    }
    if (rawHostname.length > MAX_DNS_HOSTNAME_LEN || RAW_IPV4_RE.test(rawHostname)) {
      throw makeCodedError(
        TypeError,
        "InvalidHostname",
        `Invalid hostname '${rawHostname}': raw IP addresses and hostnames exceeding ${MAX_DNS_HOSTNAME_LEN} chars are forbidden`,
      );
    }
    if (!DNS_HOSTNAME_RE.test(rawHostname)) {
      throw makeCodedError(
        TypeError,
        "InvalidHostname",
        `Invalid hostname '${rawHostname}': must be a valid dotted DNS domain name`,
      );
    }
    const lastLabel = rawHostname.split(".").pop() || "";
    if (/^\d+$/.test(lastLabel)) {
      throw makeCodedError(
        TypeError,
        "InvalidHostname",
        `Invalid hostname '${rawHostname}': numeric-only top-level label is forbidden`,
      );
    }
    return rawHostname.toLowerCase();
  }

  function validateDnsRecordType(rawType) {
    const clean = typeof rawType === "string" ? rawType.trim().toUpperCase() : "";
    if (!ALLOWED_DNS_RECORD_SET.has(clean)) {
      throw makeCodedError(
        TypeError,
        "InvalidRecordType",
        `Unsupported DNS recordType '${String(rawType)}'; allowed: ${ALLOWED_DNS_RECORD_TYPES.join(", ")}`,
      );
    }
    return clean;
  }

  const dnsKit = Object.freeze({
    async lookup(hostname, { recordType = "A" } = {}) {
      const cleanHost = validateDnsHostname(hostname);
      const cleanType = validateDnsRecordType(recordType);
      const measuredAt = Number(nowFn());

      const runQuery = async () => {
        if (cleanType === "A") {
          const rows = await dnsImpl.resolve4(cleanHost);
          return Array.isArray(rows) ? rows.slice(0, MAX_DNS_RECORDS).map((r) => String(r)) : [];
        }
        if (cleanType === "AAAA") {
          const rows = await dnsImpl.resolve6(cleanHost);
          return Array.isArray(rows) ? rows.slice(0, MAX_DNS_RECORDS).map((r) => String(r)) : [];
        }
        if (cleanType === "TXT") {
          const rows = await dnsImpl.resolveTxt(cleanHost);
          return Array.isArray(rows)
            ? rows.slice(0, MAX_DNS_RECORDS).map((entry) => (Array.isArray(entry) ? entry.join("") : String(entry)))
            : [];
        }
        const rows = await dnsImpl.resolveMx(cleanHost);
        return Array.isArray(rows)
          ? rows.slice(0, MAX_DNS_RECORDS).map((entry) => ({
              exchange: String(entry?.exchange ?? ""),
              priority: Number(entry?.priority ?? 0),
            }))
          : [];
      };

      let timer = null;
      try {
        const records = await Promise.race([
          runQuery(),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              const err = new Error(`DNS lookup timed out after ${MAX_DNS_TIMEOUT_MS}ms`);
              err.code = "ETIMEOUT";
              reject(err);
            }, MAX_DNS_TIMEOUT_MS);
          }),
        ]);
        return {
          hostname: cleanHost,
          recordType: cleanType,
          records,
          measuredAt,
        };
      } catch (err) {
        return {
          hostname: cleanHost,
          recordType: cleanType,
          records: [],
          error: String(err?.code || err?.message || "DNS_ERROR"),
          measuredAt,
        };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  });

  function resolveXdgStatePath(rel, { allowRoot = false } = {}) {
    const raw = typeof rel === "string" ? rel.trim() : "";
    if (!raw && allowRoot) {
      return { target: effectiveXdgStateRoot, cleanRel: "" };
    }
    if (!raw) {
      throw makeCodedError(Error, "PathEscapeError", "xdgState path must be a non-empty relative path");
    }
    const normalizedPosix = raw.replace(/\\/g, "/");
    if (
      normalizedPosix.includes("\0") ||
      normalizedPosix.startsWith("/") ||
      /^[A-Za-z]:/.test(normalizedPosix)
    ) {
      throw makeCodedError(Error, "PathEscapeError", `Path '${rel}' must be relative inside XDG_STATE_HOME`);
    }
    const segments = normalizedPosix.split("/").filter(Boolean);
    for (const seg of segments) {
      if (seg === "..") {
        throw makeCodedError(Error, "PathEscapeError", `Parent traversal '..' is forbidden in xdgState path '${rel}'`);
      }
      if (SENSITIVE_STATE_SEGMENT_RE.test(seg)) {
        throw makeCodedError(
          Error,
          "PathEscapeError",
          `Sensitive path segment '${seg}' is blocked inside xdgState`,
        );
      }
    }
    const target = path.resolve(effectiveXdgStateRoot, normalizedPosix);
    if (!isWithinDir(effectiveXdgStateRoot, target)) {
      throw makeCodedError(Error, "PathEscapeError", `Path '${rel}' escapes XDG_STATE_HOME`);
    }
    if (fsImpl.existsSync(effectiveXdgStateRoot)) {
      const realRoot = fsImpl.realpathSync(effectiveXdgStateRoot);
      if (fsImpl.existsSync(target)) {
        const realTarget = fsImpl.realpathSync(target);
        if (realTarget !== realRoot && !isWithinDir(realRoot, realTarget)) {
          throw makeCodedError(Error, "PathEscapeError", `Symlink '${rel}' escapes XDG_STATE_HOME`);
        }
      }
    }
    const cleanRel = path.relative(effectiveXdgStateRoot, target).split(path.sep).join("/");
    return { target, cleanRel };
  }

  const xdgState = Object.freeze({
    list(relDir = "") {
      const { target } = resolveXdgStatePath(relDir, { allowRoot: true });
      if (!fsImpl.existsSync(target)) return [];
      const entries = fsImpl.readdirSync(target, { withFileTypes: true });
      return entries
        .map((e) => (typeof e === "string" ? e : String(e?.name || "")))
        .filter((name) => name && !name.startsWith(".") && !SENSITIVE_STATE_SEGMENT_RE.test(name))
        .sort()
        .slice(0, MAX_XDG_STATE_LIST);
    },
    readText(relPath) {
      const { target } = resolveXdgStatePath(relPath, { allowRoot: false });
      const buf = fsImpl.readFileSync(target);
      const rawText = capUtf8Bytes(buf, MAX_XDG_STATE_READ_BYTES);
      return redactNetworkPii(rawText).replace(EMAIL_RE, "[REDACTED_EMAIL]");
    },
  });

  async function runApprovedCli(bin, argv = [], opts = {}) {
    const cleanBin = normalizeBinName(bin);
    if (!approvedCliSet.has(cleanBin)) {
      throw makeCodedError(
        Error,
        "CliNotAllowed",
        `Binary '${cleanBin}' is not approved for '${safeName}'. Declare it in requestedCli and obtain user approval before mounting.`,
      );
    }
    if (!Array.isArray(argv)) {
      throw makeCodedError(Error, "CliNotAllowed", "CLI argv must be an array of strings");
    }
    if (argv.length > MAX_CLI_ARGS) {
      throw makeCodedError(Error, "CliNotAllowed", `CLI argv exceeds maximum ${MAX_CLI_ARGS} arguments`);
    }
    let totalBytes = 0;
    const cleanArgv = argv.map((arg) => {
      if (typeof arg !== "string") {
        throw makeCodedError(Error, "CliNotAllowed", "Every CLI argument must be a string");
      }
      if (arg.includes("\0")) {
        throw makeCodedError(Error, "CliNotAllowed", "CLI argument contains null byte");
      }
      totalBytes += Buffer.byteLength(arg, "utf8");
      return arg;
    });
    if (totalBytes > MAX_APPROVED_CLI_ARG_BYTES) {
      throw makeCodedError(
        Error,
        "CliNotAllowed",
        `CLI argv total bytes (${totalBytes}) exceeds ${MAX_APPROVED_CLI_ARG_BYTES} byte limit`,
      );
    }

    const requestedTimeout = Number(opts?.timeoutMs ?? opts?.timeout ?? 30_000);
    const timeout = Number.isFinite(requestedTimeout)
      ? Math.max(50, Math.min(MAX_APPROVED_CLI_TIMEOUT_MS, requestedTimeout))
      : 30_000;

    const resolvedBin = osName === "linux" && execImpl === execFileAsync
      ? resolveRealCliBinary(cleanBin, { env, fsImpl })
      : cleanBin;

    const isolateCwd = opts?.isolatedCwd !== false;
    let tempCwd = null;
    try {
      if (isolateCwd && execImpl === execFileAsync) {
        tempCwd = fs.mkdtempSync(path.join(os.tmpdir(), "spec-approved-cli-"));
      }
      const rawResult = await execImpl(resolvedBin, cleanArgv, {
        ...(tempCwd ? { cwd: tempCwd } : {}),
        timeout,
        maxBuffer: MAX_CLI_STDOUT_BYTES,
        shell: false,
        windowsHide: true,
      });
      const rawStdout = typeof rawResult === "string" ? rawResult : rawResult?.stdout ?? "";
      const rawStderr = typeof rawResult === "string" ? "" : rawResult?.stderr ?? "";
      return {
        ok: true,
        bin: cleanBin,
        argv: [...cleanArgv],
        stdout: capUtf8Bytes(rawStdout, MAX_CLI_STDOUT_BYTES),
        stderr: capUtf8Bytes(rawStderr, MAX_CLI_STDOUT_BYTES),
      };
    } finally {
      if (tempCwd) {
        try {
          fs.rmSync(tempCwd, { recursive: true, force: true });
        } catch {}
      }
    }
  }

  return Object.freeze({
    platform: platformInfo,
    host: hostInfo,
    runAllowlistedCli,
    runApprovedCli,
    readProcSys,
    xdgState,
    dns: dnsKit,
    state,
    jailFs,
    crypto: cryptoKit,
    quantize,
    requireUserActivation,
    enforceCooldown,
    redactNetworkPii,
  });
}
