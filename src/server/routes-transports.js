import { readJsonBody, sendJson } from "./http-utils.js";

export async function handleTransportRoutes(req, res, reqUrl, ctx) {
  const { pathname } = reqUrl;
  const { router, server, tracesDir } = ctx;

  if (pathname === "/api/transports") {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    const schemas = router.listTransportSchemas();
    sendJson(res, 200, { ok: true, count: schemas.length, transports: schemas });
    return true;
  }

  if (pathname === "/api/transport-call") {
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
    const transport = typeof body?.transport === "string" ? body.transport.trim() : "";
    const method = typeof body?.method === "string" ? body.method.trim() : "";
    const params = body?.params && typeof body.params === "object" ? body.params : {};
    if (!transport || !method) {
      sendJson(res, 400, {
        ok: false,
        error: "transport and method must be non-empty strings",
        code: "InvalidRequest",
      });
      return true;
    }

    const addr = server.address();
    const hostHeader = req.headers.host || (addr && typeof addr === "object" ? `127.0.0.1:${addr.port}` : "127.0.0.1");
    const callerOrigin = req.headers.origin || `http://${hostHeader}`;
    const t0 = Date.now();
    try {
      const result = await router.call(callerOrigin, transport, method, params);
      sendJson(res, 200, {
        ok: true,
        transport,
        method,
        result,
        durationMs: Date.now() - t0,
      });
    } catch (err) {
      const code = err?.code || err?.name || "Error";
      const status = code === "ConsentDenied" || code === "ConsentRevoked" || code === "OriginNotAllowed" ? 403 : 400;
      sendJson(res, status, {
        ok: false,
        error: String(err?.message || err),
        code,
      });
    }
    return true;
  }

  if (pathname === "/api/permissions") {
    if (req.method === "GET") {
      sendJson(res, 200, { ok: true, ...router.getPermissionsSnapshot() });
      return true;
    }
    if (req.method === "POST") {
      try {
        const body = await readJsonBody(req, 16384);
        const action = String(body.action || "").trim();
        if (action === "set-auto-grant") {
          const snap = router.setAutoConsent(Boolean(body.enabled));
          sendJson(res, 200, { ok: true, ...snap });
          return true;
        }
        if (action === "resolve-consent") {
          if (!body.origin || !body.transport) {
            sendJson(res, 400, { ok: false, error: "resolve-consent requires origin and transport" });
            return true;
          }
          const resolved = router.resolvePendingConsent(
            String(body.origin),
            String(body.transport),
            Boolean(body.allowed),
          );
          sendJson(res, 200, { ok: true, resolved, ...router.getPermissionsSnapshot() });
          return true;
        }
        if (action === "grant") {
          if (!body.origin || !body.transport) {
            sendJson(res, 400, { ok: false, error: "grant requires origin and transport" });
            return true;
          }
          const snap = router.grant(String(body.origin), String(body.transport));
          sendJson(res, 200, { ok: true, ...snap });
          return true;
        }
        if (action === "revoke") {
          if (!body.origin || !body.transport) {
            sendJson(res, 400, { ok: false, error: "revoke requires origin and transport" });
            return true;
          }
          router.revoke(String(body.origin), String(body.transport));
          sendJson(res, 200, { ok: true, ...router.getPermissionsSnapshot() });
          return true;
        }
        sendJson(res, 400, { ok: false, error: `Unknown permissions action '${action}'` });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      }
      return true;
    }
    sendJson(res, 405, { ok: false, error: "Method not allowed" });
    return true;
  }

  if (pathname === "/api/transport-sim") {
    if (req.method === "GET") {
      sendJson(res, 200, { ok: true, ...router.middleware.getStatus() });
      return true;
    }
    if (req.method === "POST") {
      try {
        const body = await readJsonBody(req, 65536);
        const action = String(body.action || "").trim();
        const extra = {};
        if (action === "set-faults") {
          extra.faults = router.middleware.setFaults(body.faults || body);
        } else if (action === "clear-faults") {
          extra.faults = router.middleware.clearFaults();
        } else if (action === "start-record") {
          extra.recording = router.middleware.startRecording(body.slug);
        } else if (action === "stop-record") {
          extra.trace = router.middleware.stopRecording(tracesDir);
        } else if (action === "start-replay") {
          extra.replay = router.middleware.startReplay(body.slug || body.trace, {
            speed: body.speed,
            loop: body.loop,
            dir: tracesDir,
          });
        } else if (action === "stop-replay") {
          extra.stopped = router.middleware.stopReplay();
        } else if (action === "delete-trace") {
          extra.deleted = router.middleware.deleteTrace(body.slug, tracesDir);
        } else if (action === "reset-telemetry") {
          router.middleware.resetTelemetry();
        } else {
          sendJson(res, 400, { ok: false, error: `Unknown transport-sim action '${action}'` });
          return true;
        }
        sendJson(res, 200, { ok: true, ...extra, ...router.middleware.getStatus() });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      }
      return true;
    }
    sendJson(res, 405, { ok: false, error: "Method not allowed" });
    return true;
  }

  return false;
}
