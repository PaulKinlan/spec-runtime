# Contributing to Spec Runtime

Thanks for your interest in contributing! Spec Runtime is an experimental workbench for prototyping proposed Web APIs, hardware/OS bridges, and spec engineering workflows without rebuilding Chromium.

---

## Development Setup

Requirements:
- **Node.js >= 22.12.0**
- **Chrome** or **Chrome for Testing** (only needed for interactive browser launches; all unit & HTTP tests run headless without launching Chrome)
- *(Optional, macOS only)* Xcode Command Line Tools (`swiftc`) for compiling native helpers in [`helpers/`](./helpers/)

```bash
git clone https://github.com/PaulKinlan/spec-runtime.git
cd spec-runtime
npm install
npm test
```

To try the interactive demos without an LLM API key:

```bash
npm run demo:mock
```

To test against a live LLM, copy [`.env.example`](./.env.example) to `.env` or export a provider key (e.g., `GEMINI_API_KEY=... npm run demo`).

---

## Codebase Map

The repository is organized into two main layers:

### Layer 1: Core Runtime
- [`src/cli.js`](./src/cli.js) — CLI entrypoint and argument parsing
- [`src/cdp-harness.js`](./src/cdp-harness.js) — Chrome/CDP lifecycle, response interception, CSP header patching, and `Runtime.addBinding` RPC bridge
- [`src/spec-parser.js`](./src/spec-parser.js) — HTML spec extraction (`text/spec`, `capability-spec`, `rel="spec"`), SRI verification, and shim injection
- [`src/proxy-shells.js`](./src/proxy-shells.js) — Lazy `<link rel="spec">` and recursive `window.api.*` Proxy wrappers
- [`src/pipeline.js`](./src/pipeline.js) — End-to-end synthesis, caching, and materialization pipeline
- [`src/llm-bridge.js`](./src/llm-bridge.js) — Vercel AI SDK 7 provider router and model catalog (offline mocks live in [`src/mocks/llm-shim-mocks.js`](./src/mocks/llm-shim-mocks.js))
- [`src/verifier.js`](./src/verifier.js) — `node:vm` contract verification for synthesized shims
- [`src/transports/`](./src/transports/) — 18 pre-audited narrow host transports + `TransportRouter`
- [`src/host-primitives.js`](./src/host-primitives.js) & [`src/host-synthesizer.js`](./src/host-synthesizer.js) — Opt-in constrained runtime host transport synthesis

### Layer 2: Workbench Server, Studios & Demos
- [`src/demo-server.js`](./src/demo-server.js) & [`src/server/`](./src/server/) — Local workbench HTTP server split into focused route modules (`routes-core.js`, `routes-host-transports.js`, `routes-ide.js`, `routes-hf-diagnostics.js`, `routes-transports.js`, `routes-spec-labs.js`)
- [`src/idl-studio.js`](./src/idl-studio.js) & [`src/templates/starter-idl-templates.js`](./src/templates/starter-idl-templates.js) — WebIDL API Studio & 24 starter templates
- [`src/interop-lab.js`](./src/interop-lab.js), [`src/ergonomics-lab.js`](./src/ergonomics-lab.js), [`src/security-fuzzer.js`](./src/security-fuzzer.js), [`src/spec-graduation.js`](./src/spec-graduation.js), [`src/surface-synthesizer.js`](./src/surface-synthesizer.js), [`src/devrel-packet.js`](./src/devrel-packet.js) — Spec Engineering Labs
- [`demos/`](./demos/) — Workbench UI and reference demos
- [`standalone-apps/`](./standalone-apps/) — 5×5 decoupled static web apps with zero workbench dependencies

---

## Conventions & Guardrails

1. **Zero forbidden DOM sinks in `demos/` and `standalone-apps/`:**
   - Tests strictly enforce no `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, or `eval` across UI scripts and HTML pages. Build DOM nodes with `document.createElement` / `textContent` (see the `el()` helper in [`demos/workbench.js`](./demos/workbench.js)).
2. **Narrow, safe host transports:**
   - Never pass untrusted input to a shell (`exec` / `sh -c`). Always use `execFile` with allowlisted binaries and validated arguments.
   - Enforce per-origin consent, cooldowns/rate limits, privacy quantization, and graceful cross-OS fallbacks (so tests and demos work on macOS, Linux, and Windows).
3. **Standalone apps stay decoupled:**
   - Files under [`standalone-apps/`](./standalone-apps/) must have zero references to `workbench.js`, `shared.css`, or `/api/*` workbench endpoints, and must degrade cleanly in a stock browser.
4. **Keep tests fast and deterministic:**
   - All tests in `tests/*.test.mjs` run with `node --test` and must pass completely offline without requiring LLM API keys or external network access.

---

## Adding a New Built-In Transport

1. Add `src/transports/<name>.js` exporting a transport object with `{ name, schemaVersion, description, schemaText, call, subscribe? }`.
2. Register it in [`src/transports/index.js`](./src/transports/index.js).
3. Add deterministic mock support in [`src/verifier.js`](./src/verifier.js) and [`src/mocks/llm-shim-mocks.js`](./src/mocks/llm-shim-mocks.js) (plus a starter template in [`src/templates/starter-idl-templates.js`](./src/templates/starter-idl-templates.js) if appropriate).
4. Add unit tests covering nominal behavior, cross-OS fallback, and boundary refusals, then verify with `npm test`.
