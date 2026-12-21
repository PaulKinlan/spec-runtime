import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { clearCachedArtifacts, getCachedArtifact, putCachedArtifact } from "../src/cache.js";
import { patchCspHeadersForInjectedScripts } from "../src/cdp-harness.js";
import { parseArgs } from "../src/cli.js";
import { startDemoServer } from "../src/demo-server.js";
import {
  createModelInstance,
  inferDefaultReasoningForModel,
  resolveProvider,
  resolveSynthesisReasoning,
} from "../src/llm-bridge.js";
import { extractCapabilitySpecs } from "../src/spec-parser.js";
import { startStandaloneServer } from "../src/standalone-server.js";
import { createLineHelperDaemon } from "../src/transports/helper-daemon.js";
import { createMacosAmbientLightTransport } from "../src/transports/macos-ambient-light.js";
import { verifyDiscoveredApi, verifySynthesizedShim } from "../src/verifier.js";
import {
  MockCustomEvent,
  createBaseBrowserGlobals,
  createTrackedTimers,
  resolveGlobalMount,
} from "../src/vm-sandbox.js";

test("cache.js serves hot in-memory hits and invalidates on clear or file update", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spec-opt-cache-"));
  try {
    const key = "abc123def456";
    const payload = { artifactKey: key, code: "(() => {})()", generatedAt: Date.now() };
    const p = putCachedArtifact(key, payload, tmpDir);

    const hit1 = getCachedArtifact(key, tmpDir);
    const hit2 = getCachedArtifact(key, tmpDir);
    assert.equal(hit1, hit2, "repeated reads with unchanged mtime should return cached object");

    // Mutate file on disk with a bumped mtime to confirm invalidation works cleanly
    const updated = { ...payload, code: "(() => { /* v2 */ })()" };
    fs.writeFileSync(p, JSON.stringify(updated), "utf8");
    const bumped = new Date(Date.now() + 5000);
    fs.utimesSync(p, bumped, bumped);
    const hit3 = getCachedArtifact(key, tmpDir);
    assert.equal(hit3.code, updated.code);

    const removed = clearCachedArtifacts(tmpDir);
    assert.equal(removed, 1);
    assert.equal(getCachedArtifact(key, tmpDir), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("extractCapabilitySpecs fast-paths spec-less HTML and fetches multiple external specs in parallel", async () => {
  const plainSpecs = await extractCapabilitySpecs("<!doctype html><html><body><h1>No specs</h1></body></html>");
  assert.deepEqual(plainSpecs, []);

  let inFlight = 0;
  let maxConcurrency = 0;
  const html = `<!doctype html><html><head>
    <link rel="capability-spec" href="/a.spec" data-mount="navigator.a" data-transport="macos-thermal">
    <link rel="capability-spec" href="/b.spec" data-mount="navigator.b" data-transport="macos-haptics">
    <link rel="capability-spec" href="/c.spec" data-mount="navigator.c" data-transport="macos-ambient-light">
  </head><body></body></html>`;

  const specs = await extractCapabilitySpecs(html, {
    baseUrl: "http://127.0.0.1:4174/",
    fetchSpec: async (url) => {
      inFlight += 1;
      maxConcurrency = Math.max(maxConcurrency, inFlight);
      await new Promise((r) => setTimeout(r, 20));
      inFlight -= 1;
      return `interface SpecFor_${path.basename(url, ".spec")} {};`;
    },
  });

  assert.equal(specs.length, 3);
  assert.deepEqual(
    specs.map((s) => s.mount),
    ["navigator.a", "navigator.b", "navigator.c"],
    "parallel external spec fetches must preserve document order",
  );
  assert.ok(maxConcurrency >= 2, `expected concurrent spec fetches, observed maxConcurrency=${maxConcurrency}`);
});

test("resolveSynthesisReasoning picks fast attempt-1 levels, escalates on retry, and honors overrides", () => {
  const helium = { provider: "google", model: "gemini-helium", googleApi: "interactions" };
  const hydrogen = { provider: "google", model: "gemini-4-hydrogen", googleApi: "interactions" };
  const flashLite = { provider: "google", model: "gemini-3.5-flash-lite", googleApi: "interactions" };
  const ollama = { provider: "ollama", model: "qwen3-coder:latest", googleApi: null };

  assert.equal(resolveSynthesisReasoning(helium, { attempt: 1, task: "synthesize", env: {} }), "minimal");
  assert.equal(resolveSynthesisReasoning(helium, { attempt: 2, task: "synthesize", env: {} }), "medium");
  assert.equal(resolveSynthesisReasoning(helium, { attempt: 1, task: "plan", env: {} }), "minimal");

  assert.equal(resolveSynthesisReasoning(hydrogen, { attempt: 1, task: "synthesize", env: {} }), "low");
  assert.equal(resolveSynthesisReasoning(hydrogen, { attempt: 2, task: "synthesize", env: {} }), "medium");
  assert.equal(resolveSynthesisReasoning(hydrogen, { attempt: 1, task: "plan", env: {} }), "low");

  assert.equal(resolveSynthesisReasoning(flashLite, { attempt: 1, task: "synthesize", env: {} }), "minimal");
  assert.equal(resolveSynthesisReasoning(flashLite, { attempt: 2, task: "synthesize", env: {} }), "medium");
  assert.equal(resolveSynthesisReasoning(flashLite, { attempt: 1, task: "plan", env: {} }), "minimal");

  assert.equal(resolveSynthesisReasoning(hydrogen, { attempt: 1, llmOptions: { reasoning: "high" }, env: {} }), "high");
  assert.equal(resolveSynthesisReasoning(hydrogen, { attempt: 1, env: { SPEC_LLM_REASONING: "none" } }), "none");
  assert.equal(resolveSynthesisReasoning(ollama, { attempt: 1, env: {} }), undefined);

  // resolveProvider -> createModelInstance -> inferDefaultReasoningForModel propagates reasoning without polluting keys
  const resolvedHigh = resolveProvider(
    { GEMINI_API_KEY: "test-key" },
    { provider: "google", model: "gemini-4-carbon", googleApi: "interactions", reasoning: "high" },
  );
  assert.deepEqual(Object.keys(resolvedHigh).sort(), ["googleApi", "model", "provider"]);
  const modelHigh = createModelInstance(resolvedHigh, { GEMINI_API_KEY: "test-key" });
  assert.equal(inferDefaultReasoningForModel(modelHigh, {}), "high");

  const resolvedFast = resolveProvider(
    { GEMINI_API_KEY: "test-key" },
    { provider: "google", model: "gemini-3.5-flash-lite", googleApi: "generateContent", reasoning: "minimal" },
  );
  const modelFast = createModelInstance(resolvedFast, { GEMINI_API_KEY: "test-key" });
  assert.equal(inferDefaultReasoningForModel(modelFast, {}), "minimal");

  const resolvedAutoHelium = resolveProvider(
    { GEMINI_API_KEY: "test-key" },
    { provider: "google", model: "gemini-helium", googleApi: "interactions", reasoning: "auto" },
  );
  const modelAutoHelium = createModelInstance(resolvedAutoHelium, { GEMINI_API_KEY: "test-key" });
  assert.equal(inferDefaultReasoningForModel(modelAutoHelium, {}), "minimal");

  const resolvedAuto = resolveProvider(
    { GEMINI_API_KEY: "test-key" },
    { provider: "google", model: "gemini-4-hydrogen", googleApi: "interactions", reasoning: "auto" },
  );
  const modelAuto = createModelInstance(resolvedAuto, { GEMINI_API_KEY: "test-key" });
  assert.equal(inferDefaultReasoningForModel(modelAuto, {}), "low");
});

test("parseArgs validates --reasoning flag cleanly", () => {
  const ok = parseArgs(["--reasoning=low", "--mock"], {});
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.reasoning, "low");

  const bad = parseArgs(["--reasoning=extreme"], {});
  assert.ok(bad.errors.some((e) => e.includes("--reasoning")));
});

test("patchCspHeadersForInjectedScripts returns headers untouched when no CSP header exists", () => {
  const headers = [{ name: "Content-Type", value: "text/html; charset=utf-8" }];
  const out = patchCspHeadersForInjectedScripts(headers, '<script data-spec-mount="navigator.x">1</script>');
  assert.strictEqual(out, headers);
});

test("macos-ambient-light queries targeted IOMobileFramebuffer class instead of full ioreg tree", async () => {
  const calls = [];
  const transport = createMacosAmbientLightTransport({
    execImpl: async (cmd, args) => {
      calls.push({ cmd, args });
      return { stdout: '"AmbientBrightness" = 131072\n"IOMFBBrightnessLevel" = 3276800' };
    },
  });
  const res = await transport.call("readQuantized", {});
  assert.equal(res.quantized, true);
  if (process.platform === "darwin") {
    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, "ioreg");
    assert.ok(calls[0].args.includes("-c"), "should target a specific IOKit class");
    assert.ok(calls[0].args.includes("IOMobileFramebuffer"), "should target IOMobileFramebuffer");
    assert.ok(!calls[0].args.includes("-l"), "must not run slow full-tree ioreg -l");
    assert.equal(res.source, "ioreg-AmbientBrightness");
  }
});

test("createLineHelperDaemon serializes concurrent requests over one persistent child and closes cleanly", async () => {
  const daemon = createLineHelperDaemon({
    args: ["-e", 'const rl=require("readline").createInterface({input:process.stdin});rl.on("line",l=>console.log("echo:"+l));'],
    idleMs: 5000,
    timeoutMs: 2000,
  });
  try {
    const [a, b, c] = await Promise.all([
      daemon.send(process.execPath, "one"),
      daemon.send(process.execPath, "two"),
      daemon.send(process.execPath, "three"),
    ]);
    assert.deepEqual([a, b, c], ["echo:one", "echo:two", "echo:three"]);
  } finally {
    daemon.close();
  }
});

test("verifySynthesizedShim and verifyDiscoveredApi clean up leaked intervals in finally", async () => {
  const leakyShim = `(() => {
    setInterval(() => {}, 10);
    Object.defineProperty(navigator, "leaky", { value: { ok: true }, configurable: true });
  })();`;
  const r1 = await verifySynthesizedShim({ mount: "navigator.leaky", transport: "pure-js" }, leakyShim);
  assert.equal(r1.ok, true);

  const leakyDisc = `(() => {
    window.__specInstalledApis["math.leak"] = async () => {
      setInterval(() => {}, 10);
      return { ok: true };
    };
  })();`;
  const r2 = await verifyDiscoveredApi(
    { path: "math.leak", argShapes: [] },
    { status: "pure-js", matchedTransports: [] },
    leakyDisc,
  );
  assert.equal(r2.ok, true);
});

test("demo-server and standalone-server serve /favicon.ico cleanly and support ?optional=1 on devrel-packets", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spec-opt-http-"));
  const demo = await startDemoServer({ port: 0, devrelPacketsDir: tmpDir });
  const standalone = await startStandaloneServer({ port: 0 });
  try {
    const favDemo = await fetch(`${demo.origin}/favicon.ico`);
    assert.equal(favDemo.status, 200);
    assert.match(favDemo.headers.get("content-type") || "", /image\/svg\+xml/);

    const favStandalone = await fetch(`${standalone.origin}/favicon.ico`);
    assert.equal(favStandalone.status, 200);
    assert.match(favStandalone.headers.get("content-type") || "", /image\/svg\+xml/);

    const optRes = await fetch(`${demo.origin}/api/devrel-packets/nonexistent-slug?optional=1`);
    assert.equal(optRes.status, 200);
    const optJson = await optRes.json();
    assert.equal(optJson.ok, true);
    assert.equal(optJson.found, false);
    assert.equal(optJson.packet, null);

    const strictRes = await fetch(`${demo.origin}/api/devrel-packets/nonexistent-slug`);
    assert.equal(strictRes.status, 404);

    // /workbench-nav.js is served cleanly with ETag caching
    const navRes = await fetch(`${demo.origin}/workbench-nav.js`);
    assert.equal(navRes.status, 200);
    assert.ok(navRes.headers.get("etag"), "/workbench-nav.js should include an ETag");

    // /api/config supports live reasoning effort updates & validation
    const cfgOk = await fetch(`${demo.origin}/api/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "google", model: "gemini-3.5-flash-lite", googleApi: "generateContent", reasoning: "minimal" }),
    });
    assert.equal(cfgOk.status, 200);
    const cfgOkJson = await cfgOk.json();
    assert.equal(cfgOkJson.ok, true);
    assert.equal(cfgOkJson.current.reasoning, "minimal");
    assert.equal(cfgOkJson.resolved.googleApi, "generateContent");

    const cfgBad = await fetch(`${demo.origin}/api/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reasoning: "turbo-max" }),
    });
    assert.equal(cfgBad.status, 400);
  } finally {
    demo.server.close();
    await standalone.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("vm-sandbox.js tracks/cleans timers, constructs CustomEvent, and resolves mount paths", () => {
  const ev = new MockCustomEvent("reading", { detail: { lux: 180 } });
  assert.equal(ev.type, "reading");
  assert.deepEqual(ev.detail, { lux: 180 });

  const timers = createTrackedTimers();
  let fired = 0;
  timers.setTimeout(() => { fired += 1; }, 5000);
  timers.setInterval(() => { fired += 1; }, 5000);
  assert.equal(timers.activeTimeouts.size, 1);
  assert.equal(timers.activeIntervals.size, 1);
  timers.cleanup();
  assert.equal(timers.activeTimeouts.size, 0);
  assert.equal(timers.activeIntervals.size, 0);
  assert.equal(fired, 0);

  const globals = createBaseBrowserGlobals(timers);
  assert.equal(globals.CustomEvent, MockCustomEvent);
  assert.equal(typeof globals.performance.now, "function");

  const sandbox = {
    window: { PressureObserver: { kind: "observer" }, api: { nested: 42 } },
    navigator: { thermal: { read: () => "nominal" } },
  };
  assert.equal(resolveGlobalMount(sandbox, "navigator.thermal"), sandbox.navigator.thermal);
  assert.equal(resolveGlobalMount(sandbox, "window.PressureObserver"), sandbox.window.PressureObserver);
  assert.equal(resolveGlobalMount(sandbox, "globalThis.api.nested"), 42);
  assert.equal(resolveGlobalMount(sandbox, "PressureObserver"), sandbox.window.PressureObserver);
  assert.equal(resolveGlobalMount(sandbox, ""), undefined);
  assert.equal(resolveGlobalMount(sandbox, "navigator.missing.deep"), undefined);
});
