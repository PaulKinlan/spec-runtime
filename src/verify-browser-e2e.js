import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { NAV_GROUPS } from "../demos/workbench-nav.js";
import { createActivityBus } from "./activity-bus.js";
import { launchSpecBrowser } from "./cdp-harness.js";
import { startDemoServer } from "./demo-server.js";
import { createDefaultOriginTrialConfig, createDefaultRuntimeConfig } from "./server/http-utils.js";
import { createStandaloneServer } from "./standalone-server.js";
import { TransportRouter } from "./transports/index.js";

function collectWorkbenchRoutes() {
  const routes = [];
  for (const grp of NAV_GROUPS) {
    for (const item of grp.items) {
      if (!routes.includes(item.href)) routes.push(item.href);
      if (item.variants) {
        for (const v of item.variants) {
          if (!routes.includes(v.href)) routes.push(v.href);
        }
      }
    }
  }
  return routes;
}

const TIMING_JITTER_CATEGORIES = new Set([
  "long-animation-frame",
  "longtask",
  "largest-contentful-paint",
]);

export async function runBrowserE2e({
  headless = true,
  mock = true,
  strictDiagnostics = true,
  strictTiming = false,
  onLog = console.log,
} = {}) {
  const startedAt = performance.now();
  const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), "spec-browser-e2e-"));
  const tmpDiag = path.join(tmpCache, "diagnostics.jsonl");
  const activityBus = createActivityBus();
  const runtimeConfig = createDefaultRuntimeConfig();
  runtimeConfig.update({ mock, useCache: true });
  const originTrialConfig = createDefaultOriginTrialConfig();
  const router = new TransportRouter({ autoConsent: true });

  const standaloneServer = createStandaloneServer();
  let demoInfo = null;
  let launched = null;

  try {
    await new Promise((resolve) => standaloneServer.listen(0, "127.0.0.1", resolve));
    const standaloneOrigin = `http://127.0.0.1:${standaloneServer.address().port}`;

    demoInfo = await startDemoServer({
      port: 0,
      allowHostSynthesis: true,
      cacheDir: tmpCache,
      diagnosticsLogPath: tmpDiag,
      runtimeConfig,
      originTrialConfig,
      router,
      activityBus,
    });
    const workbenchOrigin = demoInfo.origin;
    router.allowedOrigins = new Set([workbenchOrigin, standaloneOrigin]);

    launched = await launchSpecBrowser({
      origin: workbenchOrigin,
      startUrl: `${workbenchOrigin}/`,
      preferChromeForTesting: true,
      headless,
      router,
      llmOptions: runtimeConfig.get(),
      useCache: true,
      cacheDir: tmpCache,
      autoGrantPermissions: true,
      getOriginTrialConfig: () => originTrialConfig.get(),
      getRuntimeConfig: () => runtimeConfig.get(),
      activityBus,
      onLog: (m) => {
        if (/error|fail/i.test(m)) onLog(m);
      },
    });

    const page = (await launched.browser.pages())[0];
    await page.setViewport({ width: 1280, height: 900 });

    const errors = [];

    async function auditPage(url, checkFn) {
      const consoleErrors = [];
      const pageErrors = [];
      const failedReqs = [];
      const onConsole = (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      };
      const onPageError = (err) => pageErrors.push(String(err?.message || err));
      const onReqFailed = (req) => {
        const errText = req.failure()?.errorText || "";
        if (errText === "net::ERR_ABORTED") return;
        failedReqs.push(`${req.url()} (${errText})`);
      };
      const onResponse = (res) => {
        if (res.status() >= 400) {
          failedReqs.push(`${res.status()} ${res.url()}`);
        }
      };

      page.on("console", onConsole);
      page.on("pageerror", onPageError);
      page.on("requestfailed", onReqFailed);
      page.on("response", onResponse);

      const t0 = performance.now();
      let extra = {};
      try {
        await page.goto(url, { waitUntil: "load", timeout: 20_000 });
        await new Promise((r) => setTimeout(r, 180));
        if (checkFn) extra = await checkFn(page);
      } catch (err) {
        pageErrors.push(`NAV_ERROR: ${err.message}`);
      } finally {
        page.off("console", onConsole);
        page.off("pageerror", onPageError);
        page.off("requestfailed", onReqFailed);
        page.off("response", onResponse);
      }

      const ms = Math.round(performance.now() - t0);
      const ok =
        consoleErrors.length === 0 &&
        pageErrors.length === 0 &&
        failedReqs.length === 0 &&
        extra?.ok !== false;
      if (!ok) {
        errors.push({ url, ms, consoleErrors, pageErrors, failedReqs, extra });
      }
      return { url, ms, ok, extra };
    }

    const workbenchRoutes = collectWorkbenchRoutes();
    onLog(`[browser-e2e] Auditing ${workbenchRoutes.length} Workbench routes in ${headless ? "headless" : "visible"} Chrome...`);

    for (const route of workbenchRoutes) {
      const r = await auditPage(`${workbenchOrigin}${route}`, async (p) =>
        p.evaluate(() => ({
          ok:
            Boolean(document.getElementById("wb-sidebar")) &&
            Boolean(document.getElementById("wb-topbar")) &&
            typeof window.__specRuntimeCall === "function",
          provCount: Array.isArray(navigator.__specProvenance) ? navigator.__specProvenance.length : 0,
        })),
      );
      onLog(`  ${r.ok ? "PASS" : "FAIL"} ${String(r.ms).padStart(4)}ms  ${route.padEnd(28)} prov=${r.extra.provCount ?? "-"}`);
    }

    // Verify Topbar Model Switcher Speed Presets & Reasoning Effort controls interactively
    const modelUiCheck = await auditPage(`${workbenchOrigin}/`, async (p) => {
      await p.waitForSelector("#wb-model-popover", { timeout: 5_000 });
      await p.waitForFunction(
        () => {
          const sel = document.querySelector('#wb-model-popover select[title="LLM Provider"]');
          return sel && sel.options.length >= 2;
        },
        { timeout: 5_000 },
      );
      return p.evaluate(async () => {
        const pop = document.getElementById("wb-model-popover");
        const providerSel = pop.querySelector('select[title="LLM Provider"]');
        const modelSel = pop.querySelector('select[title="Model ID"]');
        const googleApiSel = pop.querySelector('select[title="Google API endpoint"]');
        const reasoningSel = pop.querySelector('select[title="Synthesis reasoning effort"]');
        const presets = [...pop.querySelectorAll("[data-speed-preset]")].map((b) => b.dataset.speedPreset);
        const btnFast = pop.querySelector('[data-speed-preset="fast"]');
        const btnDeep = pop.querySelector('[data-speed-preset="deep"]');
        const btnApply = [...pop.querySelectorAll("button")].find((b) => b.textContent === "Apply");

        // Switch provider -> google, click Fast preset, Apply & verify server config
        providerSel.value = "google";
        providerSel.dispatchEvent(new Event("change", { bubbles: true }));
        btnFast.click();
        const fastSelected = {
          model: modelSel.value,
          googleApi: googleApiSel.value,
          reasoning: reasoningSel.value,
        };
        btnApply.click();
        await new Promise((r) => setTimeout(r, 120));
        const fastCfg = await fetch("/api/config", { cache: "no-store" }).then((r) => r.json());

        // Click Deep preset, Apply & verify server config
        btnDeep.click();
        btnApply.click();
        await new Promise((r) => setTimeout(r, 120));
        const deepCfg = await fetch("/api/config", { cache: "no-store" }).then((r) => r.json());

        // Restore mock provider cleanly
        providerSel.value = "mock";
        providerSel.dispatchEvent(new Event("change", { bubbles: true }));
        btnApply.click();
        await new Promise((r) => setTimeout(r, 100));

        const ok =
          presets.join(",") === "fast,balanced,deep" &&
          fastSelected.model === "gemini-3.5-flash-lite" &&
          fastSelected.googleApi === "generateContent" &&
          fastSelected.reasoning === "minimal" &&
          fastCfg.current?.reasoning === "minimal" &&
          fastCfg.resolved?.model === "gemini-3.5-flash-lite" &&
          deepCfg.current?.reasoning === "high" &&
          deepCfg.resolved?.model === "gemini-4-carbon";
        return { ok, presets, fastSelected, deepReasoning: deepCfg.current?.reasoning };
      });
    });
    onLog(`  ${modelUiCheck.ok ? "PASS" : "FAIL"} ${String(modelUiCheck.ms).padStart(4)}ms  ${"ui:model-speed-presets".padEnd(28)} ${JSON.stringify(modelUiCheck.extra)}`);

    const expectNativeAmbientLight = process.platform === "darwin" && !process.env.CI;
    const standaloneTests = [
      {
        name: "portal",
        path: "/",
        check: (p) =>
          p.evaluate(() => ({
            ok: typeof window.__specRuntimeCall === "function" && Boolean(window.api?.__isDynamicApiProxy),
          })),
      },
      {
        name: "pulse-cadence/webidl",
        path: "/pulse-cadence/webidl.html",
        check: (p) =>
          p.evaluate(async () => {
            const s = await navigator.thermal.read();
            return {
              ok: Boolean(navigator.heartRate && navigator.haptics && s?.thermalState),
              state: s?.thermalState,
            };
          }),
      },
      {
        name: "pulse-cadence/prose",
        path: "/pulse-cadence/prose.html",
        check: (p) =>
          p.evaluate(async () => {
            const s = await navigator.thermal.read();
            return {
              ok: Boolean(navigator.heartRate && navigator.haptics && s?.thermalState),
              state: s?.thermalState,
            };
          }),
      },
      {
        name: "pulse-cadence/sri-link",
        path: "/pulse-cadence/sri-link.html",
        check: (p) =>
          p.evaluate(async () => {
            const s = await navigator.thermal.read();
            return {
              ok: Boolean(navigator.heartRate && navigator.haptics && s?.thermalState),
              state: s?.thermalState,
            };
          }),
      },
      {
        name: "pulse-cadence/lazy-spec",
        path: "/pulse-cadence/lazy-spec.html",
        check: (p) =>
          p.evaluate(async () => {
            const before = Boolean(navigator.thermal?.__isLazySpecProxy);
            const s = await navigator.thermal.read();
            return { ok: before && Boolean(s?.thermalState), state: s?.thermalState };
          }),
      },
      {
        name: "pulse-cadence/window-api",
        path: "/pulse-cadence/window-api.html",
        check: (p) =>
          p.evaluate(async () => {
            const s = await window.api.thermal.read();
            return { ok: Boolean(s?.thermalState), state: s?.thermalState };
          }),
      },
      {
        name: "quiet-breath/webidl",
        path: "/quiet-breath/webidl.html",
        check: (p) =>
          p.evaluate(async () => ({
            ok: Boolean(navigator.haptics && navigator.heartRate),
          })),
      },
      {
        name: "frame-governor/lazy-spec",
        path: "/frame-governor/lazy-spec.html",
        check: (p) =>
          p.evaluate(async () => {
            const recs = await new Promise((res, rej) => {
              const t = setTimeout(() => rej(new Error("PressureObserver timeout")), 4000);
              const o = new window.PressureObserver((r) => {
                clearTimeout(t);
                o.disconnect();
                res(r);
              });
              o.observe("cpu", { sampleInterval: 500 });
            });
            return { ok: recs.length > 0, state: recs[0]?.state };
          }),
      },
      {
        name: "lumen-folio/sri-link",
        path: "/lumen-folio/sri-link.html",
        check: (p) =>
          p.evaluate(async (expectNativeSensor) => {
            const r = await navigator.ambientLight.read();
            const ok = Boolean(r?.level) && (!expectNativeSensor || r.source !== "ioreg-fallback");
            return { ok, level: r?.level, source: r?.source };
          }, expectNativeAmbientLight),
      },
      {
        name: "studio-deck/webidl",
        path: "/studio-deck/webidl.html",
        check: (p) =>
          p.evaluate(async () => {
            const [acc, pres, ws] = await Promise.all([
              navigator.accelerator.readBudget(),
              navigator.presence.readState(),
              navigator.fileWorkspace.listWorkspace(),
            ]);
            return {
              ok: Boolean(acc?.tier && pres?.state && Array.isArray(ws?.files)),
              tier: acc?.tier,
              state: pres?.state,
            };
          }),
      },
      {
        name: "studio-deck/window-api",
        path: "/studio-deck/window-api.html",
        check: (p) =>
          p.evaluate(async () => {
            const acc = await window.api.accelerator.getHardwareSummary();
            return { ok: Boolean(acc?.tier), tier: acc?.tier };
          }),
      },
    ];

    onLog(`\n[browser-e2e] Auditing ${standaloneTests.length} Standalone App routes across all 5 synthesis modes...`);
    for (const t of standaloneTests) {
      const r = await auditPage(`${standaloneOrigin}${t.path}`, t.check);
      onLog(`  ${r.ok ? "PASS" : "FAIL"} ${String(r.ms).padStart(4)}ms  ${t.name.padEnd(28)} ${JSON.stringify(r.extra)}`);
    }

    // Flush any pending beacon diagnostics
    await new Promise((r) => setTimeout(r, 200));
    const diagRes = await fetch(`${workbenchOrigin}/api/diagnostics`).then((r) => r.json());
    const diagTotal = diagRes?.summary?.total ?? 0;
    const allDiagEvents = (diagRes?.events || []).map((e) => ({
      page: e.page,
      category: e.category,
      severity: e.severity,
      message: e.message,
    }));
    const hardDiagEvents = strictTiming
      ? allDiagEvents
      : allDiagEvents.filter((e) => !TIMING_JITTER_CATEGORIES.has(e.category));
    const timingDiagEvents = allDiagEvents.filter((e) => TIMING_JITTER_CATEGORIES.has(e.category));

    onLog(
      `\n[browser-e2e] Telemetry diagnostics across full crawl: hard=${hardDiagEvents.length}, timing=${timingDiagEvents.length}, layoutShifts=${diagRes?.summary?.layoutShifts ?? 0}`,
    );
    if (strictDiagnostics && hardDiagEvents.length > 0) {
      errors.push({
        url: "/api/diagnostics",
        extra: diagRes.summary,
        events: hardDiagEvents.slice(0, 20),
      });
    }

    const durationMs = Math.round(performance.now() - startedAt);
    const totalChecks = workbenchRoutes.length + 1 + standaloneTests.length;
    if (errors.length > 0) {
      onLog(`\n[browser-e2e] FAILED (${errors.length} issue(s) across ${totalChecks} checks in ${durationMs}ms):`);
      onLog(JSON.stringify(errors, null, 2));
    } else {
      onLog(
        `[browser-e2e] PASS: ${totalChecks}/${totalChecks} Chrome+CDP checks passed with 0 errors, 0 layout shifts, and ${hardDiagEvents.length} hard diagnostics in ${(durationMs / 1000).toFixed(2)}s`,
      );
    }

    return {
      ok: errors.length === 0,
      totalChecks,
      workbenchRoutesChecked: workbenchRoutes.length,
      standaloneChecks: standaloneTests.length,
      diagnosticsTotal: diagTotal,
      hardDiagnostics: hardDiagEvents.length,
      timingDiagnostics: timingDiagEvents.length,
      durationMs,
      errors,
    };
  } finally {
    if (launched) {
      await launched.cleanup().catch(() => {});
    }
    router.closeAll();
    if (demoInfo?.server) {
      demoInfo.server.closeAllConnections?.();
      await new Promise((resolve) => demoInfo.server.close(resolve));
    }
    standaloneServer.closeAllConnections?.();
    await new Promise((resolve) => standaloneServer.close(resolve));
    fs.rmSync(tmpCache, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const argv = process.argv.slice(2);
  const headless = !argv.includes("--visible");
  const mock = !argv.includes("--live");
  const strictDiagnostics = !argv.includes("--allow-diagnostics");
  const strictTiming = argv.includes("--strict-timing");

  runBrowserE2e({ headless, mock, strictDiagnostics, strictTiming })
    .then((result) => {
      process.exit(result.ok ? 0 : 1);
    })
    .catch((err) => {
      console.error(`[browser-e2e] Fatal error: ${err?.stack || err?.message || err}`);
      process.exit(1);
    });
}
