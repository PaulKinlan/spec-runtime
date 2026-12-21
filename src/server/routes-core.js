import fs from "node:fs";
import path from "node:path";
import { getCachedArtifact, listCachedArtifacts } from "../cache.js";
import { listRuntimeTransportManifests } from "../host-synthesizer.js";
import {
  STARTER_IDL_TEMPLATES,
  deleteSavedIdlSpec,
  draftWebIdlFromDescription,
  getSavedIdlSpec,
  listSavedIdlSpecs,
  saveIdlSpec,
  synthesizeCustomIdl,
  validateIdlSpecInput,
} from "../idl-studio.js";
import { detectAvailableProviders, MODEL_CATALOG, resolveProvider } from "../llm-bridge.js";
import { computeEagerArtifactKey } from "../pipeline.js";
import { extractCapabilitySpecs } from "../spec-parser.js";
import { extractDemoSource, readJsonBody, resolveSafeFile, sendJson } from "./http-utils.js";

export async function handleCoreRoutes(req, res, reqUrl, ctx) {
  const { pathname } = reqUrl;
  const {
    demosDir,
    cacheDir,
    savedIdlDir,
    runtimeTransportsDir,
    runtimeLog,
    runtimeConfig,
    router,
    activityBus,
    diagnosticsStore,
    sseClients,
  } = ctx;

  if (pathname === "/api/activity") {
    sendJson(res, 200, { ok: true, ...activityBus.getSnapshot() });
    return true;
  }

  if (pathname === "/api/events") {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    });
    res.flushHeaders?.();
    const sendEvent = (eventName, payload) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    };
    sendEvent("snapshot", {
      ...activityBus.getSnapshot(),
      diagnosticsSummary: diagnosticsStore.getSnapshot().summary,
    });
    const unsub = activityBus.subscribe((evt) => sendEvent("activity", evt));
    const pingTimer = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(": ping\n\n");
    }, 15_000);
    pingTimer.unref?.();

    const clientEntry = {
      close() {
        clearInterval(pingTimer);
        unsub();
        sseClients.delete(clientEntry);
        if (!res.writableEnded) {
          try { res.end(); } catch {}
        }
      },
    };
    sseClients.add(clientEntry);
    req.on("close", () => clientEntry.close());
    return true;
  }

  if (pathname === "/api/config") {
    if (req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const patch = {};
        if (Object.prototype.hasOwnProperty.call(body, "provider")) {
          const p = body.provider ? String(body.provider).trim().toLowerCase() : "";
          const norm = p === "gemini" ? "google" : p;
          if (norm && !Object.prototype.hasOwnProperty.call(MODEL_CATALOG, norm)) {
            sendJson(res, 400, { ok: false, error: `Unknown provider '${norm}'` });
            return true;
          }
          patch.provider = norm || undefined;
          if (norm) patch.mock = norm === "mock";
        }
        if (Object.prototype.hasOwnProperty.call(body, "model")) {
          const m = body.model ? String(body.model).trim() : "";
          if (m.length > 120) {
            sendJson(res, 400, { ok: false, error: "Model name too long" });
            return true;
          }
          patch.model = m || undefined;
        }
        if (Object.prototype.hasOwnProperty.call(body, "googleApi")) {
          const g = body.googleApi ? String(body.googleApi).trim() : "";
          if (g && g !== "interactions" && g !== "generateContent") {
            sendJson(res, 400, { ok: false, error: `Invalid googleApi '${g}'` });
            return true;
          }
          patch.googleApi = g || undefined;
        }
        if (Object.prototype.hasOwnProperty.call(body, "reasoning")) {
          const r = body.reasoning ? String(body.reasoning).trim().toLowerCase() : "";
          if (r && !["auto", "none", "minimal", "low", "medium", "high"].includes(r)) {
            sendJson(res, 400, { ok: false, error: `Invalid reasoning '${r}'` });
            return true;
          }
          patch.reasoning = r || undefined;
        }
        if (Object.prototype.hasOwnProperty.call(body, "useCache")) {
          patch.useCache = Boolean(body.useCache);
        }

        const updated = runtimeConfig.update(patch);
        const resolved = resolveProvider(process.env, updated);
        sendJson(res, 200, { ok: true, current: updated, resolved });
        return true;
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        return true;
      }
    }

    const current = runtimeConfig.get();
    const resolved = resolveProvider(process.env, current);
    sendJson(res, 200, {
      ok: true,
      current,
      resolved,
      envProviders: detectAvailableProviders(process.env),
      catalog: MODEL_CATALOG,
    });
    return true;
  }

  if (pathname === "/api/idl-draft") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    try {
      body = await readJsonBody(req, 32768);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err), code: "InvalidJson" });
      return true;
    }
    if (!body || typeof body.prompt !== "string" || !body.prompt.trim()) {
      sendJson(res, 400, { ok: false, error: "Request body requires a non-empty 'prompt' string", code: "InvalidPrompt" });
      return true;
    }
    try {
      const cfg = runtimeConfig.get();
      const result = await draftWebIdlFromDescription({
        prompt: body.prompt,
        transportHint: body.transportHint || "auto",
        router,
        llmOptions: cfg,
        activityBus,
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      const status = err instanceof TypeError ? 400 : 500;
      sendJson(res, status, { ok: false, error: String(err?.message || err) });
    }
    return true;
  }

  if (pathname === "/api/idl-specs") {
    if (req.method === "GET") {
      sendJson(res, 200, {
        ok: true,
        specs: listSavedIdlSpecs(savedIdlDir),
        templates: STARTER_IDL_TEMPLATES,
        transports: router.listTransportSchemas(),
      });
      return true;
    }

    if (req.method === "POST") {
      let body;
      let validated;
      let saved = null;
      let persist = true;
      try {
        body = await readJsonBody(req, 65536);
        persist = body.persist !== false;
        validated = validateIdlSpecInput(body, router.listTransports());
        if (persist) {
          saved = saveIdlSpec(validated, savedIdlDir);
        }
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        return true;
      }

      if (body.synthesize === true) {
        try {
          const cfg = runtimeConfig.get();
          const synthInput = persist ? saved : { ...validated, slug: "" };
          const synthRes = await synthesizeCustomIdl(synthInput, {
            router,
            llmOptions: cfg,
            useCache: cfg.useCache !== false,
            cacheDir,
            savedIdlDir,
            activityBus,
          });
          sendJson(res, 200, {
            ok: true,
            spec: synthRes.spec,
            code: synthRes.code,
            verification: synthRes.verification,
            provenance: synthRes.provenance,
            resolvedTransports: synthRes.resolvedTransports,
            idlContract: synthRes.idlContract,
            cached: synthRes.cached,
          });
        } catch (err) {
          sendJson(res, 500, { ok: false, error: String(err?.message || err) });
        }
        return true;
      }

      sendJson(res, 200, { ok: true, spec: saved || validated });
      return true;
    }

    sendJson(res, 405, { ok: false, error: "Method not allowed" });
    return true;
  }

  if (pathname.startsWith("/api/idl-specs/")) {
    let slug;
    try {
      slug = decodeURIComponent(pathname.slice("/api/idl-specs/".length));
    } catch {
      sendJson(res, 400, { ok: false, error: "Invalid spec slug encoding" });
      return true;
    }

    if (req.method === "GET") {
      try {
        const spec = getSavedIdlSpec(slug, savedIdlDir);
        if (!spec) {
          sendJson(res, 404, { ok: false, error: `Saved spec '${slug}' not found` });
          return true;
        }
        sendJson(res, 200, { ok: true, spec });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      }
      return true;
    }

    if (req.method === "DELETE") {
      try {
        const deleted = deleteSavedIdlSpec(slug, savedIdlDir);
        sendJson(res, 200, { ok: true, deleted });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      }
      return true;
    }

    sendJson(res, 405, { ok: false, error: "Method not allowed" });
    return true;
  }

  if (pathname === "/api/nav-status") {
    const pageParam = reqUrl.searchParams.get("page") || "/";
    let relPath = String(pageParam).split(/[?#]/)[0].replace(/^\/+/, "");
    if (!relPath) relPath = "index.html";
    if (!path.extname(relPath)) relPath = `${relPath}.html`;
    const resolved = resolveSafeFile(demosDir, relPath);
    if (!resolved || !resolved.endsWith(".html")) {
      sendJson(res, 404, { ok: false, error: "Demo page not found" });
      return true;
    }

    const normalizedRel = path.relative(path.resolve(demosDir), resolved).split(path.sep).join("/");
    const rawHtml = fs.readFileSync(resolved, "utf8");
    const fetchSpec = async (specUrl) => {
      const parsed = new URL(specUrl);
      if (parsed.origin !== "http://127.0.0.1") {
        throw new Error(`Refused to fetch non-local spec URL: ${specUrl}`);
      }
      let decodedPath;
      try {
        decodedPath = decodeURIComponent(parsed.pathname);
      } catch {
        throw new Error(`Invalid local spec path: ${parsed.pathname}`);
      }
      const specFile = resolveSafeFile(demosDir, decodedPath);
      if (!specFile) {
        throw new Error(`Local spec file not found: ${parsed.pathname}`);
      }
      return fs.readFileSync(specFile, "utf8");
    };

    try {
      const specs = await extractCapabilitySpecs(rawHtml, { baseUrl: "http://127.0.0.1/", fetchSpec });
      const eagerSpecs = specs.filter((s) => s.mode !== "lazy-proxy");
      const cfg = runtimeConfig.get();
      const providerInfo = resolveProvider(process.env, cfg);
      const useCache = cfg.useCache !== false;
      const mounts = eagerSpecs.map((s) => s.mount);
      const allEagerCached = eagerSpecs.every((spec) =>
        Boolean(
          getCachedArtifact(
            computeEagerArtifactKey(spec, router.getTransportSchema(spec.transport), providerInfo),
            cacheDir,
          )?.code,
        ),
      );
      const eager = eagerSpecs.length > 0;
      const cached = eager ? (useCache && allEagerCached) : true;
      const needsSynthesis = eager && !cached;

      sendJson(res, 200, {
        ok: true,
        page: `/${normalizedRel}`,
        eager,
        cached,
        needsSynthesis,
        mounts,
        provider: providerInfo.provider,
        model: providerInfo.model,
        googleApi: providerInfo.googleApi,
      });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err) });
    }
    return true;
  }

  if (pathname === "/api/demo-source") {
    const page = reqUrl.searchParams.get("page") || "/index.html";
    const data = extractDemoSource(demosDir, page, router.listTransportSchemas());
    if (!data) {
      sendJson(res, 404, { ok: false, error: "Demo page not found" });
      return true;
    }
    let runtimeTransports = [];
    try {
      runtimeTransports = listRuntimeTransportManifests(runtimeTransportsDir).map((m) => ({
        name: m.name,
        description: m.description || "",
        installed: Boolean(router.getTransport(m.name)),
        approved: Boolean(m.approved),
        requestedCli: Array.isArray(m.requestedCli) ? m.requestedCli : [],
        schemaText: m.schemaText || "",
        code: m.code || "",
      }));
    } catch {}
    sendJson(res, 200, { ok: true, ...data, runtimeTransports });
    return true;
  }

  if (pathname === "/api/provenance") {
    const disk = listCachedArtifacts(cacheDir).map((a) => ({
      artifactKey: a.artifactKey,
      specHash: a.specHash,
      mount: a.mount,
      transport: a.transport,
      format: a.format,
      sourceKind: a.sourceKind,
      integrity: a.integrity,
      provider: a.provider,
      model: a.model,
      googleApi: a.googleApi ?? null,
      attempts: a.attempts,
      verification: a.verification,
      synthesisMs: a.synthesisMs,
      generatedAt: a.generatedAt,
      code: a.code,
    }));
    sendJson(res, 200, { ok: true, artifacts: disk, recentEvents: runtimeLog.slice(-30) });
    return true;
  }

  return false;
}
