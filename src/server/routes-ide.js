import {
  IDE_DEMO_STARTERS,
  deleteIdeDemo,
  exportStandaloneIdeHtml,
  generateIdeDemo,
  getIdeDemo,
  listIdeDemos,
  saveIdeDemo,
  validateIdeDemoInput,
} from "../ide-builder.js";
import { discoverAndMaterializeApi } from "../pipeline.js";
import { readJsonBody, sendJson } from "./http-utils.js";

export async function handleIdeRoutes(req, res, reqUrl, ctx) {
  const { pathname } = reqUrl;
  const { ideDemosDir, runtimeConfig, router, cacheDir, activityBus } = ctx;

  if (pathname === "/api/ide-demos") {
    if (req.method === "GET") {
      sendJson(res, 200, {
        ok: true,
        starters: IDE_DEMO_STARTERS,
        saved: listIdeDemos(ideDemosDir),
      });
      return true;
    }
    if (req.method === "POST") {
      try {
        const body = await readJsonBody(req, 1024 * 1024);
        const demo = saveIdeDemo(body, ideDemosDir);
        sendJson(res, 200, {
          ok: true,
          demo,
          saved: listIdeDemos(ideDemosDir),
        });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err), code: err?.code || "InvalidIdeDemo" });
      }
      return true;
    }
    sendJson(res, 405, { ok: false, error: "Method not allowed" });
    return true;
  }

  if (pathname.startsWith("/api/ide-demos/")) {
    let id;
    try {
      id = decodeURIComponent(pathname.slice("/api/ide-demos/".length));
    } catch {
      sendJson(res, 400, { ok: false, error: "Invalid IDE demo id encoding" });
      return true;
    }
    if (req.method === "GET") {
      try {
        const demo = getIdeDemo(id, ideDemosDir);
        if (!demo) {
          sendJson(res, 404, { ok: false, error: `IDE demo '${id}' not found` });
          return true;
        }
        sendJson(res, 200, { ok: true, demo });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
      }
      return true;
    }
    if (req.method === "DELETE") {
      try {
        const deleted = deleteIdeDemo(id, ideDemosDir);
        sendJson(res, 200, { ok: true, deleted });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
      }
      return true;
    }
    sendJson(res, 405, { ok: false, error: "Method not allowed" });
    return true;
  }

  if (pathname === "/api/ide-generate") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    try {
      body = await readJsonBody(req, 1024 * 1024);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err), code: "InvalidJson" });
      return true;
    }
    try {
      const cfg = runtimeConfig.get();
      const result = await generateIdeDemo({
        prompt: body?.prompt || "",
        apiStyle: body?.apiStyle || "proxy",
        specContext: body?.specContext || null,
        router,
        llmOptions: cfg,
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      const code = err?.code || err?.name || "Error";
      const status = code === "InvalidIdeDemo" || code === "ForbiddenDomSink" || err instanceof TypeError ? 400 : 500;
      sendJson(res, status, { ok: false, error: String(err?.message || err), code });
    }
    return true;
  }

  if (pathname === "/api/discover-api") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    try {
      body = await readJsonBody(req, 1024 * 1024);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err), code: "InvalidJson" });
      return true;
    }
    try {
      const cfg = runtimeConfig.get();
      const reqPayload = body?.request && typeof body.request === "object" ? body.request : body;
      const resMat = await discoverAndMaterializeApi({
        request: reqPayload,
        router,
        llmOptions: cfg,
        useCache: cfg.useCache,
        cacheDir,
        activityBus,
      });
      sendJson(res, 200, {
        ok: true,
        status: resMat.status,
        plan: resMat.plan,
        provenance: resMat.provenance,
        code: resMat.code || null,
        error: resMat.error || null,
      });
    } catch (err) {
      const code = err?.code || err?.name || "Error";
      const status = code === "InvalidDiscoveryRequest" || err instanceof TypeError ? 400 : 500;
      sendJson(res, status, { ok: false, error: String(err?.message || err), code });
    }
    return true;
  }

  if (pathname === "/api/ide-export") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    try {
      const body = await readJsonBody(req, 1024 * 1024);
      const validated = validateIdeDemoInput(body);
      const html = exportStandaloneIdeHtml(validated);
      sendJson(res, 200, {
        ok: true,
        filename: `${validated.id}.html`,
        html,
      });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err), code: err?.code || "InvalidIdeDemo" });
    }
    return true;
  }

  return false;
}
