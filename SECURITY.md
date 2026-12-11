# Security Policy & Threat Model

Spec Runtime is a **local browser-engineering research prototype** designed to explore runtime WebIDL synthesis and capability boundaries. Please read this document carefully before running it against third-party websites or enabling elevated flags.

---

## Security Architecture: The Two-Half Split

Spec Runtime separates untrusted web content from privileged OS operations across two halves:

1. **Browser Renderer Sandbox (Untrusted):** Synthesized WebIDL shims and protocol decoders run inside Chrome's renderer process. They cannot import Node modules or access host OS frameworks directly.
2. **Host Transport Router (Trusted Node Process):** Privileged operations cross Chrome DevTools Protocol (`Runtime.addBinding`) into pre-audited transport modules in [`src/transports/`](./src/transports/). Transports enforce:
   - Origin allowlists (`--allow-origin`, `--target-url`)
   - Per-origin user consent (unless `--auto-consent` / `--auto-grant` is set)
   - Transient `userActivation` checks and cooldown rate limits (e.g., 50 ms on haptics)
   - Privacy quantization before readings leave the host (e.g., 5 coarse ambient lux buckets, redacted mDNS IPs, zero calendar titles)
   - Path jailing with symlink traversal rejection (`os-file-workspace`, `ctx.jailFs`)
   - Fixed-argv `execFile` invocations (no shell interpolation)

---

## Known Prototype Limitations (Important!)

Because this is a local research harness, several deliberate shortcuts exist today that make it **unsuitable as a hardened general-purpose browser**:

1. **`node:vm` is NOT a security boundary.**
   - Both [`src/verifier.js`](./src/verifier.js) (which smoke-tests synthesized browser shims) and [`src/host-synthesizer.js`](./src/host-synthesizer.js) (which executes opt-in `host-*` transports) use Node's `node:vm` module and regex-based static checks.
   - Per Node.js documentation, `node:vm` should never be treated as a hostile-code sandbox. A malicious page containing prompt-injection inside `<script type="text/spec">` could attempt to steer an LLM into generating a `node:vm` escape payload during verification.
   - **Guidance:** Only attach Spec Runtime to trusted local or allowlisted test origins, or run it inside an isolated container/VM.
2. **Localhost Workbench Server Trust Model.**
   - The local workbench server ([`src/demo-server.js`](./src/demo-server.js)) binds to `127.0.0.1` and exposes administrative endpoints (`/api/permissions`, `/api/origin-trial`, `/api/host-transports/install`, `/api/transport-call`, `/api/config`).
   - Treat the local workbench as a single-user dev server: do not expose it to a network interface (`0.0.0.0`) or run untrusted web sessions in other browsers while elevated flags (`--allow-host-synthesis`, `--auto-grant`) are active.
3. **Opt-In Flags Elevate Risk.**
   - `--allow-host-synthesis` allows drafting and hot-mounting synthesized Node host transports over `ctx.*` primitives.
   - `--auto-grant` / `--auto-consent` disables interactive per-origin consent prompts.
   - `--allow-remote-specs` allows fetching `<link rel="spec">` documents from HTTPS origins outside the default standards allowlist (`w3c.github.io`, `wicg.github.io`, `whatwg.org`, `tc39.es`).

---

## Reporting a Vulnerability

If you discover a security vulnerability (such as a path-jail bypass in `os-file-workspace` / `host-primitives`, a command-injection flaw in a built-in transport, or an origin-allowlist bypass):

- Please open a **GitHub Security Advisory** (private vulnerability report) on [PaulKinlan/spec-runtime](https://github.com/PaulKinlan/spec-runtime/security) if enabled, or contact the maintainer privately before disclosing exploit details publicly.
- For general security architecture improvements or hardening proposals (e.g., migrating `node:vm` verification to Node's `--permission` child processes or Wasm/QuickJS isolates, or adding CSRF/Origin protection to the localhost API), public GitHub issues and pull requests are welcome.
