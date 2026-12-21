# Spec Runtime

**What if a web page could declare a browser API that doesn't exist yet—in WebIDL, plain prose, or just by calling `window.api.*`—and Chrome synthesized, verified, and mounted it on the fly over a safe hardware/OS bridge?**

Spec Runtime is a local, runnable prototype that answers that question. It attaches a Chrome DevTools Protocol (CDP) proxy to Chrome / Chrome for Testing, intercepts HTML responses, synthesizes missing Web APIs using an LLM (or a deterministic offline verifier), smoke-tests the generated JavaScript in Node before injection, and bridges privileged hardware/OS calls through narrow, pre-audited Node host transports.

Inspired by [How Might a Browser Be Developed?](https://aifoc.us/how-might-a-browser-be-developed/) and powered by **Vercel AI SDK 7** (`ai@^7.1.17`).

---

## See It in 10 Lines of HTML

Drop an inert `<script type="text/spec">` block into any HTML page—normal browsers safely ignore it, while Spec Runtime synthesizes and mounts `navigator.haptics` before your page script runs:

```html
<script type="text/spec" data-mount="navigator.haptics" data-transport="macos-haptics" data-format="webidl">
  enum HapticPattern { "generic", "alignment", "levelChange" };
  interface Haptics {
    Promise<undefined> trigger(optional HapticPattern pattern = "generic");
  };
</script>

<script type="module">
  button.addEventListener("click", () => navigator.haptics.trigger("alignment"));
</script>
```

Or skip declarations altogether and call **`window.api.*`** directly—a recursive `Proxy` inspects the call site, plans bindings against allowlisted host transports, and refuses unbridged or unsafe operations (`usb.flashRawFirmware()`, `shell.exec()`).

---

## Quickstart

Requires **Node.js >= 22.12** and **Chrome** (or Chrome for Testing).

### 1. Instant Offline Demo (No API Key Required)

```bash
git clone https://github.com/PaulKinlan/spec-runtime.git
cd spec-runtime
npm install
npm test
npm run demo:mock
```

This opens two tabs in Chrome:
- **Tab 1:** Five completely independent, zero-workbench web apps hosted on an external HTTPS origin ([`standalone-apps/`](./standalone-apps/README.md)), each implemented across all 5 synthesis modes (5×5 = 25 pages).
- **Tab 2:** The local **Spec Runtime Workbench** (`http://127.0.0.1:4174/?inspector=stream`) streaming synthesis stages, generated JS, verification assertions, and transport calls live.

### 2. Try With a Live LLM

Copy [`.env.example`](./.env.example) or export any supported provider key (`GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY`, or `OLLAMA_BASE_URL`):

```bash
GEMINI_API_KEY=... npm run demo

# Or run completely locally against the standalone static origin (no remote URLs):
npm run serve:standalone   # Terminal 1: http://127.0.0.1:4173
npm run demo:local         # Terminal 2: attaches Chrome + Workbench (:4174)
```

> [!NOTE]
> **macOS native hardware helpers (optional):** On macOS with Xcode Command Line Tools (`swiftc`), 6 Swift helpers in [`helpers/`](./helpers/) compile automatically at startup (or manually via `npm run build-helpers`) for real Taptic Engine haptics, CoreBluetooth BLE GATT, thermal pressure, Metal accelerator budgets, HDR display geometry, and Apple `NaturalLanguage`. On Linux, Windows, or macOS without `swiftc`, every transport falls back gracefully to deterministic simulation.

---

## Architecture: Two Layers & Two-Half Security Split

Spec Runtime is structured into two layers:

1. **Layer 1 — Spec Runtime Core (`src/cli.js`, `src/cdp-harness.js`, `src/pipeline.js`, `src/transports/`):** The CDP response interceptor, 5 capability synthesis mechanisms, content-addressed cache, verifier, and 18 narrow host transports. Works against *any* allowlisted origin—including plain static sites with zero workbench code.
2. **Layer 2 — Spec Engineering Workbench (`demos/`, `src/demo-server.js`, `src/server/`):** An optional local web UI for drafting WebIDL specs, running differential WPT interop tests, fuzzing security boundaries, prototyping HTML-in-Canvas/CSS Paint primitives, and inspecting live synthesis telemetry.

Across both layers, untrusted browser code and privileged host code are separated by a **Two-Half Security Split**:

```mermaid
flowchart LR
  subgraph Untrusted["Chrome Renderer Sandbox (Untrusted Page + Synthesized Shims)"]
    HTML["HTML Page<br/>(text/spec, SRI link, lazy link, or window.api.*)"]
    Shim["Synthesized Pure-JS WebIDL Shim<br/>(EventTarget, DataView, AbortSignal)"]
    HTML --> Shim
  end

  subgraph Bridge["CDP Proxy & Policy Gate"]
    CDP["Fetch.enable + Runtime.addBinding<br/>(Origin allowlist, per-origin consent, SRI verify)"]
    LLM["Vercel AI SDK 7 / Offline Mock<br/>+ node:vm Contract Check + Disk Cache"]
    CDP <--> LLM
  end

  subgraph Trusted["Node Host Process (Pre-Audited Narrow Transports)"]
    Router["TransportRouter<br/>(userActivation, cooldowns, quantization, path jail)"]
    Native["18 Built-In Transports + Optional Swift Helpers<br/>(or opt-in audited host-* runtime transports)"]
    Router --> Native
  end

  Shim <-->|"__specHostRpc"| CDP
  CDP <--> Router
```

> [!WARNING]
> **Research Prototype — Read [`SECURITY.md`](./SECURITY.md) Before Pointing at Untrusted Sites:**
> `node:vm` is used as a fast contract smoke-tester, **not** a hostile-code security sandbox. Only run Spec Runtime against trusted origins, and review [`SECURITY.md`](./SECURITY.md) before enabling `--allow-host-synthesis` or `--auto-grant`.

---

## Five Capability Synthesis Mechanisms

Every app in [`standalone-apps/`](./standalone-apps/README.md) demonstrates all five declaration patterns side by side:

| # | Mechanism | When Synthesis Runs | Best For |
| --- | --- | --- | --- |
| 1 | **Inline WebIDL** `<script type="text/spec" data-format="webidl">` | Eager (before page `<script type="module">`) | Single-file prototypes with strict WebIDL types |
| 2 | **Inline Prose** `<script type="text/spec" data-format="prose">` | Eager | Rapid natural-language exploration |
| 3 | **SRI-Pinned External Spec** `<link rel="capability-spec" integrity="sha384-...">` | Eager (after cryptographic digest check) | Shareable, reproducible specs cached across origins |
| 4 | **Lazy Spec Proxy** `<link rel="spec" data-mount="window.PressureObserver">` | Deferred (`new Proxy()` trap on first call) | Zero-cost load for large W3C/WHATWG specs |
| 5 | **Zero-Spec Discovery** `window.api.*` | On-the-fly at call site | Exploratory coding before freezing a spec |

---

## 18 Built-In Host Transports (Real Hardware vs. Simulated)

All host transports live in [`src/transports/`](./src/transports/) and run cleanly on macOS, Linux, and Windows (with automatic fallbacks where native OS APIs aren't available).

| Layer / Platform | Transport(s) | Real OS / Hardware Backing | Simulated / Fallback Behavior | Key Boundary / Guard |
| --- | --- | --- | --- | --- |
| **BLE & Sensors** | `ble-gatt`, `macos-haptics`, `macos-thermal`, `macos-ambient-light` | **macOS:** Swift helpers (`CoreBluetooth`, `NSHapticFeedbackManager`, `ProcessInfo.thermalState`) + `pmset` / `ioreg` | Deterministic 0x2A37 HR stream, simulated haptics/thermal/lux on non-macOS or without `swiftc` | Per-origin consent, `userActivation` + 50 ms haptics cooldown, 5 quantized lux buckets |
| **Compute & Presence** | `os-accelerator`, `os-presence` | **macOS:** Swift `Metal` helper + `ioreg` HID idle / DND; **Linux:** `gdbus` / sysfs probes | `os.totalmem()` / coarse idle fallback | Quantized memory/GPU budgets; coarse presence state only |
| **Local AI & Vision** | `os-local-ai-vision` | **macOS:** Swift `NaturalLanguage` helper | Deterministic JS NLP/tokenization fallback | 8 KB input cap (`InputTooLarge`); zero network egress |
| **File Workspace** | `os-file-workspace` | Real filesystem operations on all OSes inside `.cache/sandbox-workspace` | — (always real inside jailed directory) | Strict symlink & traversal jail (`PathEscapeError`); reversible Trash/restore |
| **Desktop Shell & Display** | `os-desktop-shell`, `os-display-geometry`, `os-audio-state` | **macOS:** Swift `AppKit`/`CoreGraphics` display helper + audio probes | Deterministic multi-display & hotkey/notification simulation | Reserved OS hotkey blocklist (`ReservedHotkeyError`); quantized HDR headroom; anonymized audio routes |
| **Discovery, Intents & LAN** | `os-mdns`, `os-app-intents`, `os-continuity-network` | **macOS:** `shortcuts list`, network path probes | Simulated mDNS directory, deterministic 30-min calendar free/busy slots, simulated Handoff/network | Allowlisted action/mDNS types; redacted IPs/MACs/SSIDs; zero calendar event titles; refuses `shell.exec` |
| **Identity & Security** | `os-biometrics-attest`, `os-security-devices` | Real Node `crypto` P-256 origin-scoped keypairs | Simulated hardware presence / security-key operations | Non-exportable keys; refuses raw firmware flashing (`OperationRefused`) |
| **Windows Specialist** | `win-shell-npu` | **Windows:** guarded Win32/NPU queries | Explicit cross-host simulation on macOS/Linux | Allowlisted WinRT actions (`ActionNotAllowed` on `powershell.exec`); quantized NPU tier |
| **Linux Specialist** | `linux-portal-pipewire` | **Linux:** guarded `gdbus` / `pw-dump` / `wayland-info` | Explicit cross-host simulation on macOS/Windows | Anonymized PipeWire nodes (zero serials/MACs); read-only D-Bus introspection |

With `--allow-host-synthesis`, you can also draft, statically audit, 3-OS dry-run, explicitly approve, hot-mount, and export custom `host-*` transports over constrained `ctx.*` primitives (`src/host-primitives.js`, `src/host-synthesizer.js`).

---

## Supported LLM Providers & Models

Switch providers via `--provider`, `--model`, `--reasoning=<auto|none|minimal|low|medium|high>`, environment variables, or the live browser switcher (with **Fast / Balanced / Deep** speed presets):

- **Google Gemini (`GEMINI_API_KEY` / `GOOGLE_GENERATIVE_AI_API_KEY`):** default `gemini-helium` (`helium`), plus `gemini-4-carbon` (`carbon`), `gemini-4-neon` (`neon`), `gemini-4-argon` (`argon`), `gemini-4-hydrogen` (`hydrogen`), `gemini-3.8-flash`, `gemini-3.5-flash-lite` (`flash-lite`). Uses `@ai-sdk/google` `.interactions(...)` by default (`--google-api=generateContent` overrides).
- **Anthropic (`ANTHROPIC_API_KEY`):** default `claude-sonnet-5-6` (`sonnet`), plus `claude-opus-5-6` (`opus`), `claude-fable-5-2` (`fable`), `claude-haiku-5-5` (`haiku`).
- **OpenAI (`OPENAI_API_KEY`):** default `gpt-6.2-sol` (`sol`), plus `gpt-6.3-astra` (`astra`), `gpt-6.1-terra` (`terra`), `gpt-6-luna` (`luna`), `gpt-6.1-sol`.
- **Groq (`GROQ_API_KEY`):** default `openai/gpt-oss-120b`, plus `openai/gpt-oss-20b`, `qwen/qwen3-32b`, `meta-llama/llama-4-maverick-17b-128e-instruct`, `llama-3.3-70b-versatile`.
- **Ollama (`OLLAMA_BASE_URL`):** default `qwen3-coder:latest`.
- **Offline Mock (`--mock` or no API key):** deterministic verifier-backed synthesizer for every built-in demo.

---

<details>
<summary><strong>Workbench Pages & Spec Engineering Labs (27 Pages)</strong></summary>

- **Start Here & Authoring:** `/` (Overview & API Composer), `/about.html` (Two-Half Architecture Guide), `/build.html` (Generate all 5 formats + preview from one prompt), `/docs.html` (Reference Docs), `/transports.html` (Transport Directory & RPC Schemas).
- **Studios & Labs:** `/idl-studio.html` (WebIDL Studio with 24 starter templates & Runtime Host Builder), `/hf-api-studio.html` (Hugging Face / `webai.show` model -> typed WebIDL APIs), `/window-api.html` (Split-Pane Live App IDE & `window.api.*` Playground), `/spec-labs.html` (7-tab Spec Labs: Fault Sim, Differential WPT Interop, Ergonomics A/B, Boundary Audit, Engine Graduation, Surfaces/Origin Trial, DX Friction Rehearsal), `/os-capabilities.html` (6-tab OS Capabilities Playground), `/primitive-lab.html` (HTML-in-Canvas, `CSS.paintWorklet`, `CSS.highlights`, and 5 pure-software JS primitives).
- **Multi-API App Testbeds:** `/app-workout.html` (Workout Coach), `/app-reader.html` (Focus Reader), `/app-ai-studio.html` (Local AI Studio), `/app-desk-control.html` (Desk Hub).
- **Baseline & Format Comparison Demos:** `/heart-rate.html` (`-proxy`, `-prose`), `/haptics.html` (`-proxy`), `/thermal.html` (`-proxy`), `/ambient-light.html` (`-proxy`), `/compute-pressure.html`, `/compare-formats.html`, `/loading.html`.

</details>

<details>
<summary><strong>CLI Commands & Useful Recipes</strong></summary>

```bash
# Help & discovery
node src/cli.js --help
node src/cli.js --help host-synthesis
node src/cli.js --list-models
node src/cli.js --list-demos
node src/cli.js --list-transports

# Stream raw generated JS tokens directly to the terminal
GEMINI_API_KEY=... node src/cli.js --stream-code --auto-consent --demo=heart-rate

# Attach verified specs to a custom allowlisted origin
node src/cli.js --mock --auto-grant --allow-origin=https://example.com --target-url=https://example.com/

# Deploy your own copy of the 5x5 standalone demo matrix to Cloudflare Workers
npm run deploy:standalone

# Run full headless Chrome + CDP E2E audit across all Workbench & Standalone routes
npm run verify:browser

# Run end-to-end verification against the public HTTPS matrix
npm run verify:public:live
```

</details>

---

## Repository Layout

```text
spec-runtime/
├── src/
│   ├── cli.js, cdp-harness.js, pipeline.js, spec-parser.js, proxy-shells.js  # Layer 1: Core CDP runtime
│   ├── llm-bridge.js, api-discovery.js, verifier.js, cache.js                # Synthesis, verification & cache
│   ├── transports/              # 18 narrow pre-audited OS & hardware transports
│   ├── host-primitives.js, host-synthesizer.js                               # Opt-in runtime host synthesis
│   ├── demo-server.js, server/  # Layer 2: Modular HTTP workbench server & routes
│   ├── idl-studio.js, ide-builder.js, hf-api-studio.js, suite-builder.js     # Authoring studios
│   ├── interop-lab.js, ergonomics-lab.js, security-fuzzer.js, ...            # Spec engineering labs
│   ├── mocks/, templates/       # Extracted offline mock shims & starter WebIDL templates
│   └── standalone-server.js     # Plain static origin server for standalone-apps/
├── demos/                       # 27 workbench UI & reference demo pages
├── standalone-apps/             # 5x5 decoupled static apps (deployable to Cloudflare Workers)
├── helpers/                     # 6 optional macOS Swift hardware helpers
├── docs/                        # 8 detailed architecture & engineering design docs
└── tests/                       # 207 unit & HTTP integration tests (node --test)
```

## Documentation & Community

- **Architecture & Design Docs:** [`docs/README.md`](./docs/README.md) (covers the CDP proxy, tiered renderer ladder, native escape hatch, WebIDL Studio, and runtime boundaries)
- **Standalone 5×5 Apps:** [`standalone-apps/README.md`](./standalone-apps/README.md)
- **Security & Threat Model:** [`SECURITY.md`](./SECURITY.md)
- **Contributing Guide:** [`CONTRIBUTING.md`](./CONTRIBUTING.md)
- **License:** [Apache-2.0](./LICENSE)
