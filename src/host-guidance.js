function freezeProfile(profile) {
  return Object.freeze({
    id: profile.id,
    layer: profile.layer,
    title: profile.title,
    services: profile.services || "",
    configAndState: profile.configAndState || "",
    commands: profile.commands || "",
    caveats: profile.caveats || "",
  });
}

export const HOST_GUIDANCE_PROFILES = Object.freeze({
  // --- Layer 1: Operating Systems ---
  "os:linux": freezeProfile({
    id: "os:linux",
    layer: "os",
    title: "Linux",
    services: "Session/system daemons via systemd (`systemctl --user`) or OpenRC/D-Bus (`gdbus`); hardware nodes under `/sys/class/` and `/proc/`.",
    configAndState: "Writable user config in `$XDG_CONFIG_HOME` (`~/.config/`), read-only/non-secret state in `$XDG_STATE_HOME` (`~/.local/state/`), user binaries in `~/.local/bin/`.",
    commands: "Prefer `ctx.readProcSys` for `/sys` & `/proc` telemetry, `ctx.xdgState` for local state files, and JSON flags (`-j`, `--json`, `-t`) on allowlisted CLIs.",
    caveats: "Never modify `/usr/` or `/etc/`; treat desktop/hardware nodes as optional and return graceful fallbacks when absent (e.g. desktop without battery/backlight).",
  }),
  "os:darwin": freezeProfile({
    id: "os:darwin",
    layer: "os",
    title: "macOS (Darwin)",
    services: "WindowServer, CoreAudio, IOKit, CoreBluetooth, AppIntents/Shortcuts, and launchd user agents (`~/Library/LaunchAgents/`).",
    configAndState: "User defaults via `defaults read`, app support in `~/Library/Application Support/`, preferences in `~/Library/Preferences/`.",
    commands: "Prefer built-in `macos-*` / `os-*` transports first; for host bridges use `pmset -g`, `ioreg`, `sysctl`, `scutil`, `sw_vers`, `system_profiler`, `shortcuts list`.",
    caveats: "Use read-only `defaults read` / `pmset -g` queries only; respect TCC permissions and avoid assuming Linux `/proc` or `/sys` exist.",
  }),
  "os:win32": freezeProfile({
    id: "os:win32",
    layer: "os",
    title: "Windows",
    services: "SCM Windows services, WinRT/DWM desktop shell, DirectML/NPU runtime, and Toast/Taskbar APIs.",
    configAndState: "User config/state under `%APPDATA%` and `%LOCALAPPDATA%`; installed tools resolved from `PATH`.",
    commands: "Prefer `win-shell-npu` and `os-*` transports first; for host bridges use read-only `pnputil /enum-*`, `systeminfo`, `netsh ... show`, `where`.",
    caveats: "Never emit mutating `netsh` verbs (`set`, `add`, `delete`, `reset`); keep argv shell-free (`shell: false`).",
  }),

  // --- Layer 2: CPU Architectures ---
  "arch:x64": freezeProfile({
    id: "arch:x64",
    layer: "arch",
    title: "x86_64",
    services: "Standard desktop/server CPU topology, ACPI thermal/power interfaces, PCIe/DRM GPUs.",
    configAndState: "Thermal/hwmon sensors typically exposed via `/sys/class/hwmon/` and `/sys/class/thermal/` (Linux) or `ioreg`/`sysctl` (macOS).",
    commands: "`lscpu`, `lspci`, `sensors -j` (Linux); `sysctl` (macOS).",
    caveats: "Desktop towers often have empty `/sys/class/power_supply/` and `/sys/class/backlight/` — handle gracefully.",
  }),
  "arch:arm64": freezeProfile({
    id: "arch:arm64",
    layer: "arch",
    title: "ARM64 (aarch64)",
    services: "SoC-specific power/thermal/NPU subsystems; may use heterogeneous big.LITTLE cores.",
    configAndState: "Frequency policies under `/sys/devices/system/cpu/cpufreq/policy*` may differ per cluster.",
    commands: "Inspect available CPU/thermal nodes dynamically rather than hard-coding core counts or x86 sensor names (`coretemp`, `k10temp`).",
    caveats: "Avoid assuming x86 MSRs, BIOS/DMI tables, or discrete PCIe GPUs exist.",
  }),
  "arch:arm64-darwin": freezeProfile({
    id: "arch:arm64-darwin",
    layer: "arch",
    title: "Apple Silicon (macOS ARM64)",
    services: "Unified Memory Architecture, Metal GPU, Apple Neural Engine (ANE), and ApplePMGR thermal/power sensors.",
    configAndState: "Homebrew binaries install to `/opt/homebrew/bin` (not `/usr/local/bin`).",
    commands: "Prefer `os-accelerator` and `macos-thermal` transports; check `ioreg` and `sysctl hw.*` for silicon metadata.",
    caveats: "Do not assume Intel-only `sysctl machdep.cpu.*` keys exist on Apple Silicon.",
  }),
  "arch:arm64-linux": freezeProfile({
    id: "arch:arm64-linux",
    layer: "arch",
    title: "Linux ARM64 (Pi / Jetson / Asahi / SBC)",
    services: "SoC thermal zones, device-tree hardware descriptions, and vendor-specific GPU/V4L2/NPU drivers.",
    configAndState: "SoC telemetry lives in `/sys/class/thermal/` and `/sys/class/hwmon/` with board-specific labels.",
    commands: "Use `lscpu`, `sensors -j`, and dynamic `/sys/class/thermal/` reads without assuming ACPI or PCIe.",
    caveats: "Many SBCs lack `dmidecode`, `lspci`, or battery `power_supply` nodes.",
  }),
  "arch:arm64-win32": freezeProfile({
    id: "arch:arm64-win32",
    layer: "arch",
    title: "Windows on ARM64 (Copilot+)",
    services: "Qualcomm/ARM NPU via DirectML/ONNX Runtime, Windows App Actions, and Recall-excluded clipboard.",
    configAndState: "Native ARM64 binaries and emulated x64 apps share `%LOCALAPPDATA%` / `%APPDATA%`.",
    commands: "Prefer `win-shell-npu` transport for NPU budget, taskbar overlays, and app actions.",
    caveats: "Avoid assuming x86-only driver utilities or WMI thermal fields are populated.",
  }),
  "arch:arm": freezeProfile({
    id: "arch:arm",
    layer: "arch",
    title: "ARM32 (armv7l/armhf)",
    services: "Resource-constrained embedded/SBC Linux environment.",
    configAndState: "Lightweight `/proc/meminfo`, `/proc/loadavg`, and `/sys/class/thermal/` telemetry.",
    commands: "Keep polling intervals coarse and payloads compact; avoid heavy JSON dumps.",
    caveats: "Limited RAM/CPU budget and 32-bit process limits.",
  }),
  "arch:riscv64": freezeProfile({
    id: "arch:riscv64",
    layer: "arch",
    title: "RISC-V 64-bit",
    services: "Emerging SoC/board Linux environment with standard kernel sysfs/procfs interfaces.",
    configAndState: "Rely on portable `/proc/cpuinfo`, `/proc/meminfo`, `/sys/class/thermal/`.",
    commands: "Use portable POSIX/Linux allowlisted commands (`uname`, `lscpu`, `df`).",
    caveats: "Many desktop GPU/NPU vendor CLIs are unavailable on riscv64; always provide fallbacks.",
  }),

  // --- Layer 3: Runtime Environments ---
  "env:wsl": freezeProfile({
    id: "env:wsl",
    layer: "environment",
    title: "WSL (Windows Subsystem for Linux)",
    services: "Virtualized Linux kernel under Hyper-V with WSLg Wayland/X11 forwarding; systemd may be optional.",
    configAndState: "Linux configs in `~/.config/`; Windows host drives mounted under `/mnt/c/` (slow cross-FS IO).",
    commands: "Check `/proc/loadavg` and `/proc/meminfo`; avoid assuming direct physical battery/backlight/Bluetooth/Wi-Fi hardware.",
    caveats: "`/sys/class/hwmon/`, `upower`, `bluetoothctl`, and `nmcli` frequently fail or return empty under WSL.",
  }),
  "env:container": freezeProfile({
    id: "env:container",
    layer: "environment",
    title: "Container / Sandbox",
    services: "Isolated PID/mount/network namespaces; typically no systemd or desktop compositor.",
    configAndState: "Resource limits live in cgroup v2 (`/sys/fs/cgroup`); ephemeral root filesystem unless mounted.",
    commands: "Prefer `/proc/meminfo`, `/proc/loadavg`, `/proc/pressure/`, `df`, and `uname`.",
    caveats: "Hardware CLIs (`hyprctl`, `bluetoothctl`, `nmcli`, `sensors`, `upower`) and D-Bus portals are normally absent.",
  }),
  "env:immutable": freezeProfile({
    id: "env:immutable",
    layer: "environment",
    title: "Immutable / Declarative Root",
    services: "System packages and `/usr` are read-only or atomically managed (ostree / Nix / read-only root).",
    configAndState: "All runtime edits and user data belong in `~/.config/`, `~/.local/state/`, or declarative system definitions.",
    commands: "Prefer user-scoped CLI queries, Flatpak/XDG portals (`gdbus`), and declarative config inspection.",
    caveats: "Never suggest mutating `/usr/`, `/lib/`, or running imperative system package installs at runtime.",
  }),

  // --- Layer 4: Linux Distributions ---
  "distro:arch": freezeProfile({
    id: "distro:arch",
    layer: "distro",
    title: "Arch Linux",
    services: "Rolling-release systemd + D-Bus + modern Wayland/PipeWire stack; package state owned by pacman.",
    configAndState: "Clean upstream paths under `~/.config/`, `~/.local/state/`, and `/usr/share/`.",
    commands: "Use `loginctl`, `timedatectl`, `hostnamectl`, `nmcli`, `wpctl`, `pw-dump`, `upower`, `sensors -j`.",
    caveats: "Prefer read-only inspection; package versions track upstream closely (e.g. Qt6/PipeWire/Wayland).",
  }),
  "distro:omarchy": freezeProfile({
    id: "distro:omarchy",
    layer: "distro",
    title: "Omarchy",
    services: "Arch + Hyprland + Quickshell single-process shell (`omarchy-shell` IPC client for bar, dock, notifications, panels, OSD).",
    configAndState: "Read-only distro assets/source in `/usr/share/omarchy/` (`bin/`, `config/`, `shell/plugins/`, `default/agents/skills/`). Writable user config in `~/.config/omarchy/` (`shell.json` hot-reloads on save, `plugins/`, `themes/`, `hooks/`). Read-only runtime state in `~/.local/state/omarchy/`.",
    commands: "Check matched `omarchy-*` script headers (`# omarchy:summary=`, `# omarchy:args=`, `--json`) before calling via `requestedCli` + `ctx.runApprovedCli`; use `omarchy-shell` for live shell IPC.",
    caveats: "NEVER edit `/usr/share/omarchy/` (overwritten on update). Many `omarchy-*` scripts reject `--help` (they treat unknown args as prompt/usage errors), so rely on inspected script headers.",
  }),
  "distro:debian": freezeProfile({
    id: "distro:debian",
    layer: "distro",
    title: "Debian / Ubuntu Family",
    services: "systemd + D-Bus + NetworkManager (or netplan); older releases may use PulseAudio (`pactl`) instead of PipeWire.",
    configAndState: "User config in `~/.config/`, system state in `/etc/` (read-only for transports).",
    commands: "Support both `wpctl`/`pw-dump` and `pactl` fallback; use `nmcli`, `upower`, `timedatectl`, `hostnamectl`.",
    caveats: "Tool versions vary across LTS releases; parse flags conservatively and keep graceful fallbacks.",
  }),
  "distro:fedora": freezeProfile({
    id: "distro:fedora",
    layer: "distro",
    title: "Fedora / RHEL Family",
    services: "systemd + PipeWire + NetworkManager + Firewalld + SELinux enforcing.",
    configAndState: "User config in `~/.config/`; ostree/Silverblue/Kinoite variants have immutable `/usr`.",
    commands: "Prefer `pw-dump`, `wpctl`, `nmcli`, `gdbus` XDG Desktop Portals, and `timedatectl`/`hostnamectl`.",
    caveats: "SELinux may block unexpected socket/file access; stick strictly to standard XDG paths and `ctx.*` primitives.",
  }),
  "distro:nixos": freezeProfile({
    id: "distro:nixos",
    layer: "distro",
    title: "NixOS",
    services: "Declarative systemd services symlinked from `/nix/store/`; binaries live in `/run/current-system/sw/bin` and `~/.nix-profile/bin`.",
    configAndState: "No FHS `/usr/bin` binaries beyond `/usr/bin/env`; user configs may be read-only symlinks managed by Home Manager.",
    commands: "Invoke executables by bare name via `PATH` / `ctx.runAllowlistedCli` or `ctx.runApprovedCli` (never hard-code `/usr/bin/<tool>`).",
    caveats: "Dynamic binaries outside `/nix/store` will not run cleanly; config files under `~/.config/` may be immutable symlinks.",
  }),
  "distro:alpine": freezeProfile({
    id: "distro:alpine",
    layer: "distro",
    title: "Alpine Linux",
    services: "musl libc + BusyBox userland + OpenRC init (no systemd by default).",
    configAndState: "Minimal `/proc` and `/sys` nodes; `/etc/init.d/` holds OpenRC service scripts.",
    commands: "Use portable flags compatible with BusyBox (`df`, `uname`); do not depend on `systemctl`/`loginctl`/`hostnamectl`.",
    caveats: "GNU-only long flags and systemd commands frequently fail on BusyBox/OpenRC systems.",
  }),
  "distro:opensuse": freezeProfile({
    id: "distro:opensuse",
    layer: "distro",
    title: "openSUSE",
    services: "systemd + PipeWire + NetworkManager (or Wicked on older Leap) + Btrfs snapshots.",
    configAndState: "User config in `~/.config/` and `~/.local/state/`; MicroOS/Aeon variants have transactional read-only root.",
    commands: "Use `loginctl`, `timedatectl`, `hostnamectl`, `nmcli`, `wpctl`, `sensors -j`.",
    caveats: "Avoid assuming `apt` or `pacman` conventions; keep hardware queries distro-agnostic.",
  }),
  "distro:steamos": freezeProfile({
    id: "distro:steamos",
    layer: "distro",
    title: "SteamOS / Handheld Linux",
    services: "Immutable root + Gamescope Wayland microcompositor + systemd + PipeWire.",
    configAndState: "Writable user space under `~/.config/`, `~/.local/share/`, and `~/.local/state/`.",
    commands: "Use `upower`, `sensors -j`, `wpctl`, `pw-dump`, `/sys/class/power_supply/`, `/sys/class/backlight/`.",
    caveats: "Game Mode runs under Gamescope (not a classic desktop WM); handle missing WM IPC cleanly.",
  }),

  // --- Layer 5: Desktop / Compositor ---
  "desktop:hyprland": freezeProfile({
    id: "desktop:hyprland",
    layer: "desktop",
    title: "Hyprland (Wayland)",
    services: "Live compositor IPC via `hyprctl` (`$HYPRLAND_INSTANCE_SIGNATURE`) plus Wayland/XDG Desktop Portals (`gdbus`).",
    configAndState: "User config in `~/.config/hypr/` (hot-reloads automatically on save).",
    commands: "Use `hyprctl -j monitors`, `hyprctl -j workspaces`, `hyprctl -j activewindow`, `hyprctl -j clients`, `hyprctl -j devices` (always pass `-j` for JSON).",
    caveats: "Requires `WAYLAND_DISPLAY` + `HYPRLAND_INSTANCE_SIGNATURE`; wrap calls in try/catch for headless/non-Hyprland fallback.",
  }),
  "desktop:sway": freezeProfile({
    id: "desktop:sway",
    layer: "desktop",
    title: "Sway (Wayland)",
    services: "wlroots Wayland compositor IPC via `$SWAYSOCK` and XDG Desktop Portals.",
    configAndState: "User config in `~/.config/sway/config`.",
    commands: "Use `gdbus` portals and `wayland-info` (note: `hyprctl` is not applicable).",
    caveats: "Keep fallback clean when `$SWAYSOCK` is unset.",
  }),
  "desktop:niri": freezeProfile({
    id: "desktop:niri",
    layer: "desktop",
    title: "Niri (Wayland)",
    services: "Scrollable-tiling Wayland compositor IPC via `$NIRI_SOCKET` and XDG Desktop Portals.",
    configAndState: "User config in `~/.config/niri/config.kdl` (hot-reloads on save).",
    commands: "Prefer `gdbus` portals, `wayland-info`, and `ctx.readProcSys` for hardware info.",
    caveats: "Do not assume Hyprland or Sway IPC sockets exist.",
  }),
  "desktop:gnome": freezeProfile({
    id: "desktop:gnome",
    layer: "desktop",
    title: "GNOME (Mutter)",
    services: "Mutter compositor, GNOME Shell D-Bus services, and full XDG Desktop Portals (`org.freedesktop.portal.Desktop`).",
    configAndState: "Settings managed via dconf/GSettings (`~/.config/dconf/user`); extensions in `~/.local/share/gnome-shell/extensions/`.",
    commands: "Use `gdbus` for portal/D-Bus introspection and `linux-portal-pipewire` transport where applicable.",
    caveats: "Do not assume tiling WM IPC (`hyprctl`) exists.",
  }),
  "desktop:kde": freezeProfile({
    id: "desktop:kde",
    layer: "desktop",
    title: "KDE Plasma (KWin)",
    services: "KWin compositor, Plasma D-Bus interfaces, and XDG Desktop Portals.",
    configAndState: "INI-style configs in `~/.config/` (e.g. `kdeglobals`, `kwinrc`).",
    commands: "Use `gdbus` for portals and `linux-portal-pipewire` transport where applicable.",
    caveats: "Do not assume Hyprland/GNOME-specific keys or IPC exist.",
  }),
  "desktop:cosmic": freezeProfile({
    id: "desktop:cosmic",
    layer: "desktop",
    title: "COSMIC Desktop",
    services: "cosmic-comp Wayland compositor and XDG Desktop Portals.",
    configAndState: "RON-formatted declarative settings under `~/.config/cosmic/`.",
    commands: "Use `gdbus` portals and `wayland-info`.",
    caveats: "Do not assume GNOME dconf or Hyprland IPC exist.",
  }),
  "desktop:x11": freezeProfile({
    id: "desktop:x11",
    layer: "desktop",
    title: "X11 Session",
    services: "Xorg server (`$DISPLAY`) with EWMH/X11 window manager.",
    configAndState: "Display/input configs under `~/.config/` or `~/.Xresources`.",
    commands: "Prefer `ctx.readProcSys`, `upower`, `nmcli`, `pactl`, and `sensors -j`.",
    caveats: "Wayland compositor IPC (`hyprctl`, `wayland-info`) is unavailable on pure X11.",
  }),
  "desktop:aqua": freezeProfile({
    id: "desktop:aqua",
    layer: "desktop",
    title: "macOS Aqua / WindowServer",
    services: "WindowServer display/HDR topology, Dock, Notifications, and CoreAudio.",
    configAndState: "Managed via macOS System Settings and `defaults` domains.",
    commands: "Prefer `os-display-geometry`, `os-desktop-shell`, `os-audio-state`, and `macos-*` transports.",
    caveats: "No X11/Wayland/D-Bus portals.",
  }),
  "desktop:dwm": freezeProfile({
    id: "desktop:dwm",
    layer: "desktop",
    title: "Windows Desktop (DWM)",
    services: "Desktop Window Manager, Taskbar, Jump Lists, and Toast notifications.",
    configAndState: "Per-user settings in `%LOCALAPPDATA%` / `%APPDATA%` / Windows Registry.",
    commands: "Prefer `win-shell-npu`, `os-display-geometry`, `os-desktop-shell`, and `os-audio-state`.",
    caveats: "No X11/Wayland/D-Bus portals.",
  }),
  "desktop:headless": freezeProfile({
    id: "desktop:headless",
    layer: "desktop",
    title: "Headless / Server",
    services: "No active graphical compositor (`WAYLAND_DISPLAY` and `DISPLAY` unset).",
    configAndState: "CLI/daemon telemetry only under `/proc`, `/sys`, and `~/.local/state/`.",
    commands: "Use `/proc/loadavg`, `/proc/meminfo`, `/proc/pressure/`, `uname`, `lscpu`, `df`, `lsblk`.",
    caveats: "Display/window/audio/compositor IPC calls will fail — return `{ available: false, reason: 'headless' }` cleanly.",
  }),

  // --- Layer 6: Subsystems ---
  "subsystem:pipewire": freezeProfile({
    id: "subsystem:pipewire",
    layer: "subsystem",
    title: "PipeWire / WirePlumber",
    services: "User media graph daemon (`pipewire`, `wireplumber`) exposing audio/video nodes and volume routing.",
    configAndState: "WirePlumber overrides in `~/.config/wireplumber/`; state in `~/.local/state/wireplumber/`.",
    commands: "Use `pw-dump` (JSON graph) or `wpctl status` / `wpctl get-volume @DEFAULT_AUDIO_SINK@` (read-only).",
    caveats: "Always handle empty/headless audio graphs cleanly.",
  }),
  "subsystem:systemd": freezeProfile({
    id: "subsystem:systemd",
    layer: "subsystem",
    title: "systemd",
    services: "System/user unit manager; user units live in `~/.config/systemd/user/`.",
    configAndState: "Use `loginctl`, `timedatectl`, `hostnamectl`, `localectl` for read-only session/system state.",
    commands: "Prefer `timedatectl status`, `hostnamectl --json=short` / `localectl status`, `loginctl list-sessions --no-legend`.",
    caveats: "`systemctl` is not in the read-only allowlist unless explicitly approved; prefer `loginctl`/`timedatectl`/`hostnamectl`/`localectl`.",
  }),
  "subsystem:networkmanager": freezeProfile({
    id: "subsystem:networkmanager",
    layer: "subsystem",
    title: "NetworkManager",
    services: "D-Bus network management daemon controlling Wi-Fi, Ethernet, VPN, and connection profiles.",
    configAndState: "Connection profiles managed by NetworkManager; redact SSIDs/IPs/MACs via `ctx.redactNetworkPii()`.",
    commands: "Use terse parseable output: `nmcli -t -f TYPE,STATE,DEVICE dev` or `nmcli general status`.",
    caveats: "Always redact IP/MAC addresses before returning results to the browser.",
  }),
  "subsystem:upower": freezeProfile({
    id: "subsystem:upower",
    layer: "subsystem",
    title: "UPower",
    services: "D-Bus power & battery telemetry service (`org.freedesktop.UPower`).",
    configAndState: "Hardware backed by `/sys/class/power_supply/`.",
    commands: "Use `upower -e` and `upower -i <device>` (read-only).",
    caveats: "Desktop machines may only expose line-power or DisplayDevice with no battery.",
  }),
  "subsystem:lm-sensors": freezeProfile({
    id: "subsystem:lm-sensors",
    layer: "subsystem",
    title: "lm-sensors / hwmon",
    services: "Kernel hardware monitoring drivers exposed under `/sys/class/hwmon/`.",
    configAndState: "Read `temp*_input` (millidegrees C) or `fan*_input` via `ctx.readProcSys`.",
    commands: "Prefer `sensors -j` for structured JSON readings, falling back to `/sys/class/hwmon/`.",
    caveats: "Chip and sensor labels vary widely across AMD/Intel/ARM/VM hosts.",
  }),
  "subsystem:bluetooth": freezeProfile({
    id: "subsystem:bluetooth",
    layer: "subsystem",
    title: "BlueZ (bluetoothctl)",
    services: "Bluetooth daemon (`bluetoothd`) exposing adapters/devices over D-Bus.",
    configAndState: "MAC addresses must be redacted or anonymized via `ctx.redactNetworkPii()`.",
    commands: "Use read-only `bluetoothctl show`, `bluetoothctl devices`, `bluetoothctl devices Connected`.",
    caveats: "Hosts without a BT controller return empty/error — handle gracefully.",
  }),
  "subsystem:brightnessctl": freezeProfile({
    id: "subsystem:brightnessctl",
    layer: "subsystem",
    title: "Backlight (brightnessctl)",
    services: "Kernel backlight sysfs entries under `/sys/class/backlight/`.",
    configAndState: "External desktop monitors often use DDC/CI instead of `/sys/class/backlight/`.",
    commands: "Use machine-readable `brightnessctl -m info` (CSV: device,class,current,percent,max).",
    caveats: "Desktops without internal panels have empty `/sys/class/backlight/` — fall back cleanly.",
  }),
  "subsystem:psi-pressure": freezeProfile({
    id: "subsystem:psi-pressure",
    layer: "subsystem",
    title: "Linux PSI Pressure",
    services: "Kernel Pressure Stall Information counters for CPU, memory, and IO contention.",
    configAndState: "Read `/proc/pressure/cpu`, `/proc/pressure/memory`, `/proc/pressure/io` via `ctx.readProcSys`.",
    commands: "Parse `some avg10=... avg60=... avg300=... total=...` lines directly without spawning a CLI.",
    caveats: "Not available on kernels built without `CONFIG_PSI`.",
  }),
});

const LAYER_ORDER = Object.freeze(["os", "arch", "environment", "distro", "desktop", "subsystem"]);

function tokenize(text) {
  return new Set(
    String(text || "")
      .toLowerCase()
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 2),
  );
}

function matchProfileIds(envInfo = {}) {
  const ids = [];
  const add = (id) => {
    if (id && HOST_GUIDANCE_PROFILES[id] && !ids.includes(id)) {
      ids.push(id);
    }
  };

  const platform = String(envInfo.platform || "").toLowerCase();
  const arch = String(envInfo.arch || "").toLowerCase();
  const distroId = String(envInfo.distro?.id || "").toLowerCase();
  const idLikeTokens = String(envInfo.distro?.idLike || "")
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);
  const compositor = String(envInfo.desktop?.compositor || "").toLowerCase();
  const sessionType = String(envInfo.desktop?.sessionType || "").toLowerCase();
  const traits = envInfo.runtimeTraits || {};
  const subsystems = Array.isArray(envInfo.subsystems)
    ? envInfo.subsystems.map((s) => String(s || "").toLowerCase())
    : [];

  // Layer 1: OS
  if (platform === "linux") add("os:linux");
  else if (platform === "darwin") add("os:darwin");
  else if (platform === "win32") add("os:win32");

  // Layer 2: Architecture (+ OS-specific combo)
  if (arch === "x64" || arch === "x86_64" || arch === "amd64") {
    add("arch:x64");
  } else if (arch === "arm64" || arch === "aarch64") {
    add("arch:arm64");
    if (platform === "darwin") add("arch:arm64-darwin");
    else if (platform === "win32") add("arch:arm64-win32");
    else if (platform === "linux") add("arch:arm64-linux");
  } else if (arch === "arm" || arch === "armv7l" || arch === "armhf") {
    add("arch:arm");
  } else if (arch === "riscv64") {
    add("arch:riscv64");
  }

  // Layer 3: Runtime environments
  if (traits.isWsl) add("env:wsl");
  if (traits.isContainer) add("env:container");
  if (traits.isImmutableRoot) add("env:immutable");

  // Layer 4: Distro (idLike first so derived distros inherit base family, then specific distro)
  const mapDistro = (tok) => {
    if (tok === "arch" || tok === "archlinux" || tok === "manjaro" || tok === "endeavouros" || tok === "cachyos") return "distro:arch";
    if (tok === "omarchy") return "distro:omarchy";
    if (["debian", "ubuntu", "pop", "linuxmint", "raspbian", "kali", "elementary", "zorin"].includes(tok)) return "distro:debian";
    if (["fedora", "rhel", "centos", "rocky", "almalinux", "silverblue", "kinoite", "bazzite", "bluefin"].includes(tok)) return "distro:fedora";
    if (tok === "nixos") return "distro:nixos";
    if (tok === "alpine") return "distro:alpine";
    if (["opensuse", "opensuse-tumbleweed", "opensuse-leap", "suse", "sles", "microos", "aeon"].includes(tok)) return "distro:opensuse";
    if (tok === "steamos") return "distro:steamos";
    return null;
  };
  for (const likeTok of idLikeTokens) {
    add(mapDistro(likeTok));
  }
  if (distroId) {
    add(mapDistro(distroId));
    if (["silverblue", "kinoite", "bazzite", "bluefin", "nixos", "steamos", "microos", "aeon"].includes(distroId)) {
      add("env:immutable");
    }
  }

  // Layer 5: Desktop / Compositor
  if (compositor === "hyprland" || compositor.includes("hypr")) add("desktop:hyprland");
  else if (compositor === "sway") add("desktop:sway");
  else if (compositor === "niri") add("desktop:niri");
  else if (compositor === "mutter" || compositor.includes("gnome")) add("desktop:gnome");
  else if (compositor === "kwin" || compositor.includes("kde") || compositor.includes("plasma")) add("desktop:kde");
  else if (compositor.includes("cosmic")) add("desktop:cosmic");
  else if (compositor === "aqua" || platform === "darwin") add("desktop:aqua");
  else if (compositor === "dwm" || platform === "win32") add("desktop:dwm");
  else if (sessionType === "headless" || traits.isContainer) add("desktop:headless");
  else if (sessionType === "x11") add("desktop:x11");

  // Layer 6: Subsystems
  if (subsystems.includes("pipewire")) add("subsystem:pipewire");
  if (subsystems.includes("systemd-logind") || traits.initSystem === "systemd") add("subsystem:systemd");
  if (subsystems.includes("networkmanager")) add("subsystem:networkmanager");
  if (subsystems.includes("upower")) add("subsystem:upower");
  if (subsystems.includes("lm-sensors")) add("subsystem:lm-sensors");
  if (subsystems.includes("bluetooth")) add("subsystem:bluetooth");
  if (subsystems.includes("brightnessctl")) add("subsystem:brightnessctl");
  if (subsystems.includes("psi-pressure")) add("subsystem:psi-pressure");

  return ids;
}

export function resolveHostGuidance(envInfo = {}, { query = "" } = {}) {
  const matchedIds = matchProfileIds(envInfo);
  const queryTokens = tokenize(query);
  const profiles = matchedIds.map((id) => HOST_GUIDANCE_PROFILES[id]);

  // Keep deterministic layer order, prioritizing query-matching profiles within subsystems
  if (queryTokens.size > 0) {
    profiles.sort((a, b) => {
      const layerDiff = LAYER_ORDER.indexOf(a.layer) - LAYER_ORDER.indexOf(b.layer);
      if (layerDiff !== 0) return layerDiff;
      const aScore = [...tokenize(`${a.title} ${a.services} ${a.configAndState} ${a.commands}`)].filter((t) => queryTokens.has(t)).length;
      const bScore = [...tokenize(`${b.title} ${b.services} ${b.configAndState} ${b.commands}`)].filter((t) => queryTokens.has(t)).length;
      return bScore - aScore;
    });
  }

  return Object.freeze({
    matchedIds: Object.freeze(profiles.map((p) => p.id)),
    profiles: Object.freeze(profiles),
    services: Object.freeze(profiles.map((p) => `[${p.title}] ${p.services}`).filter(Boolean)),
    configAndState: Object.freeze(profiles.map((p) => `[${p.title}] ${p.configAndState}`).filter(Boolean)),
    commands: Object.freeze(profiles.map((p) => `[${p.title}] ${p.commands}`).filter(Boolean)),
    caveats: Object.freeze(profiles.map((p) => `[${p.title}] ${p.caveats}`).filter(Boolean)),
  });
}

function capText(text, maxChars) {
  const s = String(text || "").trim();
  if (!s || s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
}

export function formatHostGuidanceForPrompt(envInfo = {}, { query = "", maxChars = 1600 } = {}) {
  const guidance = resolveHostGuidance(envInfo, { query });
  if (!guidance.profiles.length) return "";

  const queryTokens = tokenize(query);
  const coreLayers = new Set(["os", "environment", "distro", "desktop"]);

  // Always include concise entries for core layers + any query-matched arch/subsystem profiles
  const scored = guidance.profiles.map((p, idx) => {
    const text = `${p.title} ${p.services} ${p.configAndState} ${p.commands} ${p.caveats}`;
    let hits = 0;
    if (queryTokens.size > 0) {
      for (const tok of tokenize(text)) {
        if (queryTokens.has(tok)) hits += 1;
      }
    }
    const isCore = coreLayers.has(p.layer);
    return { p, idx, isCore, hits, priority: (p.layer === "distro" && p.id !== "distro:arch" ? 5 : isCore ? 3 : 0) + hits * 2 };
  });

  scored.sort((a, b) => b.priority - a.priority || a.idx - b.idx);

  const lines = [];
  let used = 0;
  for (const { p, isCore, hits } of scored) {
    if (queryTokens.size > 0 && !isCore && hits === 0 && lines.length >= 4) continue;
    const parts = [];
    if (p.services) parts.push(`Services: ${p.services}`);
    if (p.configAndState) parts.push(`Config/State: ${p.configAndState}`);
    if (p.commands) parts.push(`Tools: ${p.commands}`);
    if (p.caveats) parts.push(`Caveat: ${p.caveats}`);
    const maxLine = p.id === "distro:omarchy" || p.id === "distro:nixos" || p.layer === "desktop" ? 420 : 280;
    const line = `- [${p.title}] ${capText(parts.join(" "), maxLine)}`;
    if (used + line.length + 1 > maxChars) {
      if (lines.length === 0) {
        lines.push(capText(line, maxChars));
      }
      break;
    }
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join("\n");
}
