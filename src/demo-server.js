import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createActivityBus } from "./activity-bus.js";
import { DEFAULT_ARTIFACTS_DIR } from "./cache.js";
import { DEFAULT_DEVREL_PACKETS_DIR } from "./devrel-packet.js";
import { DEFAULT_DIAGNOSTICS_LOG, createDiagnosticsStore } from "./diagnostics-advisor.js";
import { DEFAULT_RUNTIME_TRANSPORTS_DIR } from "./host-primitives.js";
import { DEFAULT_IDE_DEMOS_DIR } from "./ide-builder.js";
import {
  DEFAULT_SAVED_IDL_DIR,
  listSavedIdlSpecs,
  resolveCustomIdlTransports,
  synthesizeCustomIdl,
} from "./idl-studio.js";
import { resolveProvider } from "./llm-bridge.js";
import {
  MIME_BY_EXT,
  createDefaultOriginTrialConfig,
  createDefaultRuntimeConfig,
  resolveSafeFile,
} from "./server/http-utils.js";
import { handleCoreRoutes } from "./server/routes-core.js";
import { handleHfAndDiagnosticsRoutes } from "./server/routes-hf-diagnostics.js";
import { handleHostTransportRoutes } from "./server/routes-host-transports.js";
import { handleIdeRoutes } from "./server/routes-ide.js";
import { handleSpecLabRoutes } from "./server/routes-spec-labs.js";
import { handleTransportRoutes } from "./server/routes-transports.js";
import { buildOriginTrialBundle } from "./surface-synthesizer.js";
import { DEFAULT_TRACES_DIR } from "./transport-middleware.js";
import { TransportRouter } from "./transports/index.js";
import { renderWorkbenchSsrHtml } from "./workbench-ssr.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEMOS_DIR = path.join(ROOT, "demos");
export { createDefaultOriginTrialConfig };

const ROUTE_HANDLERS = [
  handleHostTransportRoutes,
  handleIdeRoutes,
  handleHfAndDiagnosticsRoutes,
  handleTransportRoutes,
  handleSpecLabRoutes,
  handleCoreRoutes,
];

export function createDemoServer({
  demosDir = DEMOS_DIR,
  cacheDir = DEFAULT_ARTIFACTS_DIR,
  savedIdlDir = DEFAULT_SAVED_IDL_DIR,
  tracesDir = DEFAULT_TRACES_DIR,
  devrelPacketsDir = DEFAULT_DEVREL_PACKETS_DIR,
  diagnosticsLogPath = DEFAULT_DIAGNOSTICS_LOG,
  allowHostSynthesis = false,
  runtimeTransportsDir = DEFAULT_RUNTIME_TRANSPORTS_DIR,
  ideDemosDir = DEFAULT_IDE_DEMOS_DIR,
  runtimeLog = [],
  runtimeConfig = createDefaultRuntimeConfig(),
  originTrialConfig = createDefaultOriginTrialConfig(),
  router = new TransportRouter({ tracesDir }),
  activityBus = createActivityBus(),
} = {}) {
  const sseClients = new Set();
  const diagnosticsStore = createDiagnosticsStore({
    logPath: diagnosticsLogPath,
    router,
    activityBus,
  });

  const resolveCodeAndTransports = async (spec, body) => {
    const cfg = runtimeConfig.get();
    let allowedTransports;
    if (Array.isArray(body?.allowedTransports)) {
      allowedTransports = body.allowedTransports;
    } else {
      allowedTransports = resolveCustomIdlTransports(spec, router).matchedTransports;
    }
    if (typeof body?.code === "string" && body.code.trim()) {
      return { code: body.code, allowedTransports };
    }
    if (spec.lastSynthesis?.code) {
      return { code: spec.lastSynthesis.code, allowedTransports };
    }
    const synth = await synthesizeCustomIdl(
      { ...spec, slug: "" },
      {
        router,
        llmOptions: cfg,
        useCache: cfg.useCache !== false,
        cacheDir,
        savedIdlDir,
        activityBus,
      },
    );
    return { code: synth.code, allowedTransports: synth.resolvedTransports };
  };

  const getOriginTrialPayload = () => {
    const config = originTrialConfig.get();
    const enabledSpecs = listSavedIdlSpecs(savedIdlDir).filter((s) => s.enabled !== false && s.lastSynthesis?.code);
    const bundlePreview = buildOriginTrialBundle({
      targetOrigin: config.targetOrigin || undefined,
      savedSpecs: enabledSpecs,
      overrideSnippet: config.overrideSnippet || "",
    });
    return { ok: true, config, bundlePreview };
  };

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = reqUrl.pathname;

    const ctx = {
      server,
      demosDir,
      cacheDir,
      savedIdlDir,
      tracesDir,
      devrelPacketsDir,
      allowHostSynthesis,
      runtimeTransportsDir,
      ideDemosDir,
      runtimeLog,
      runtimeConfig,
      originTrialConfig,
      router,
      activityBus,
      diagnosticsStore,
      sseClients,
      resolveCodeAndTransports,
      getOriginTrialPayload,
    };

    for (const handle of ROUTE_HANDLERS) {
      if (await handle(req, res, reqUrl, ctx)) return;
    }

    let relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    if (!path.extname(relPath) && !relPath.endsWith("/")) {
      const withHtml = `${relPath}.html`;
      if (fs.existsSync(path.join(demosDir, withHtml))) relPath = withHtml;
    }
    const resolved = resolveSafeFile(demosDir, relPath);
    if (!resolved) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    if (ext === ".html") {
      const rawHtml = fs.readFileSync(resolved, "utf8");
      const permSnap = router?.getPermissionsSnapshot?.() || { autoConsent: Boolean(router?.autoConsent), pending: [] };
      const providerInfo = resolveProvider(process.env, runtimeConfig.get());
      const diagSummary = diagnosticsStore.getSnapshot().summary;
      const renderedHtml = renderWorkbenchSsrHtml(rawHtml, {
        pathname,
        searchParams: reqUrl.searchParams,
        providerInfo,
        autoConsent: Boolean(permSnap.autoConsent),
        pendingConsents: Array.isArray(permSnap.pending) ? permSnap.pending : [],
        diagnosticsTotal: diagSummary?.total || 0,
      });
      res.writeHead(200, {
        "content-type": MIME_BY_EXT[ext] || "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(renderedHtml);
      return;
    }

    if (ext === ".css" || ext === ".js" || ext === ".mjs") {
      const stat = fs.statSync(resolved);
      const etag = `"${Math.trunc(stat.mtimeMs)}-${stat.size}"`;
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304, {
          etag,
          "cache-control": "no-cache",
        });
        res.end();
        return;
      }
      res.writeHead(200, {
        "content-type": MIME_BY_EXT[ext] || "application/octet-stream",
        etag,
        "cache-control": "no-cache",
      });
      fs.createReadStream(resolved).pipe(res);
      return;
    }

    res.writeHead(200, {
      "content-type": MIME_BY_EXT[ext] || "application/octet-stream",
      "cache-control": "no-store",
    });
    fs.createReadStream(resolved).pipe(res);
  });

  server.on("close", () => {
    for (const c of [...sseClients]) c.close();
    sseClients.clear();
  });

  return server;
}

export async function startDemoServer(opts = {}) {
  const server = createDemoServer(opts);
  const port = Number(opts.port || 0);
  await new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once("error", onError);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });
  const addr = server.address();
  const origin = `http://127.0.0.1:${addr.port}`;
  return { server, origin, port: addr.port };
}
