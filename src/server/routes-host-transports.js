import { probeHostEnvironment } from "../host-environment.js";
import { resolveHostGuidance } from "../host-guidance.js";
import {
  HOST_TRANSPORT_TEMPLATES,
  auditHostTransportSource,
  compileRuntimeTransport,
  deleteRuntimeTransportManifest,
  exportPermanentTransportModule,
  getRuntimeTransportManifest,
  listRuntimeTransportManifests,
  saveRuntimeTransportManifest,
  synthesizeHostTransport,
  verifyHostTransport,
} from "../host-synthesizer.js";
import { readJsonBody, sendJson } from "./http-utils.js";

export async function handleHostTransportRoutes(req, res, reqUrl, ctx) {
  const { pathname } = reqUrl;
  const { allowHostSynthesis, runtimeTransportsDir, runtimeConfig, router, activityBus } = ctx;

  if (pathname === "/api/host-transports") {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    const manifests = listRuntimeTransportManifests(runtimeTransportsDir);
    const installedNames = new Set(
      router
        .listTransportSchemas()
        .filter((t) => t.runtimeSynthesized)
        .map((t) => t.name),
    );
    const installed = manifests.filter((m) => installedNames.has(m.name)).map((m) => ({ ...m, installed: true }));
    const drafts = manifests.filter((m) => !installedNames.has(m.name)).map((m) => ({ ...m, installed: false }));
    const hostEnvironment = probeHostEnvironment();
    sendJson(res, 200, {
      ok: true,
      allowHostSynthesis: Boolean(allowHostSynthesis),
      hostEnvironment,
      hostGuidance: resolveHostGuidance(hostEnvironment),
      templates: Object.values(HOST_TRANSPORT_TEMPLATES),
      installed,
      drafts,
    });
    return true;
  }

  if (pathname === "/api/host-transports/draft") {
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
      const synth = await synthesizeHostTransport({
        name: body?.name,
        description: body?.description || "",
        webidl: body?.webidl || "",
        templateId: body?.templateId || null,
        llmOptions: cfg,
        activityBus,
      });
      const audit = synth.audit || auditHostTransportSource(synth.manifest.code);
      const verification = synth.verification || (await verifyHostTransport(synth.manifest));
      const savedManifest = saveRuntimeTransportManifest(
        {
          ...synth.manifest,
          approved: false,
          verified: Boolean(verification.ok),
          platformsVerified: Object.keys(verification.platformResults || {}).filter(
            (p) => verification.platformResults[p]?.ok,
          ),
        },
        runtimeTransportsDir,
      );
      sendJson(res, 200, {
        ok: true,
        manifest: savedManifest,
        audit,
        verification,
        allowHostSynthesis: Boolean(allowHostSynthesis),
      });
    } catch (err) {
      const code = err?.code || err?.name || "Error";
      const isClientErr =
        code === "InvalidHostTransportName" ||
        code === "HostTransportAuditFailed" ||
        code === "HostTransportVerificationFailed" ||
        code === "PathEscapeError" ||
        err instanceof TypeError;
      sendJson(res, isClientErr ? 400 : 500, {
        ok: false,
        error: String(err?.message || err),
        code,
      });
    }
    return true;
  }

  if (pathname === "/api/host-transports/install") {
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
    if (!allowHostSynthesis && body?.userApproved !== true) {
      sendJson(res, 403, {
        ok: false,
        code: "HostSynthesisDisabled",
        error: "Host transport installation requires --allow-host-synthesis or explicit userApproved: true",
      });
      return true;
    }

    let candidate = null;
    try {
      if (body?.manifest && typeof body.manifest === "object") {
        candidate = body.manifest;
      } else if (typeof body?.code === "string" && typeof body?.name === "string") {
        candidate = body;
      } else if (typeof body?.name === "string" && body.name.trim()) {
        candidate = getRuntimeTransportManifest(body.name.trim(), runtimeTransportsDir);
        if (!candidate) {
          sendJson(res, 404, {
            ok: false,
            code: "NotFound",
            error: `Runtime transport draft '${body.name.trim()}' not found`,
          });
          return true;
        }
      } else {
        sendJson(res, 400, {
          ok: false,
          code: "InvalidRequest",
          error: "Install requires 'name' of a saved draft or a manifest object with 'name' and 'code'",
        });
        return true;
      }
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err), code: err?.code || "InvalidRequest" });
      return true;
    }

    try {
      const audit = auditHostTransportSource(candidate.code);
      if (!audit.ok) {
        sendJson(res, 400, {
          ok: false,
          code: "HostTransportAuditFailed",
          error: `Static audit failed: ${audit.violations.map((v) => `${v.rule}: ${v.message}`).join("; ")}`,
          audit,
        });
        return true;
      }
      const verification = await verifyHostTransport(candidate);
      if (!verification.ok) {
        sendJson(res, 400, {
          ok: false,
          code: "HostTransportVerificationFailed",
          error: verification.error || "3-OS host transport verification failed",
          verification,
        });
        return true;
      }
      const saved = saveRuntimeTransportManifest(
        {
          ...candidate,
          approved: true,
          verified: true,
          platformsVerified: Object.keys(verification.platformResults || {}).filter(
            (p) => verification.platformResults[p]?.ok,
          ),
        },
        runtimeTransportsDir,
      );
      const compiled = compileRuntimeTransport(saved, { baseDir: runtimeTransportsDir });
      const transportSchema = router.registerTransport(compiled, { runtimeSynthesized: true });
      sendJson(res, 200, {
        ok: true,
        name: saved.name,
        manifest: saved,
        transportSchema,
        totalTransports: router.listTransports().length,
      });
    } catch (err) {
      const code = err?.code || err?.name || "Error";
      const status =
        code === "BuiltInTransportConflict" ||
        code === "InvalidHostTransportName" ||
        code === "HostTransportAuditFailed" ||
        code === "PathEscapeError"
          ? 400
          : 500;
      sendJson(res, status, { ok: false, error: String(err?.message || err), code });
    }
    return true;
  }

  if (pathname.startsWith("/api/host-transports/")) {
    const rest = pathname.slice("/api/host-transports/".length);
    const exportMatch = /^([^/]+)\/export$/.exec(rest);
    if (exportMatch) {
      if (req.method !== "GET") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return true;
      }
      let name;
      try {
        name = decodeURIComponent(exportMatch[1]);
      } catch {
        sendJson(res, 400, { ok: false, error: "Invalid transport name encoding" });
        return true;
      }
      try {
        const manifest = getRuntimeTransportManifest(name, runtimeTransportsDir);
        if (!manifest) {
          sendJson(res, 404, { ok: false, error: `Runtime transport '${name}' not found` });
          return true;
        }
        sendJson(res, 200, {
          ok: true,
          filename: `src/transports/${manifest.name}.js`,
          code: exportPermanentTransportModule(manifest),
        });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
      }
      return true;
    }

    if (req.method !== "DELETE") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let name;
    try {
      name = decodeURIComponent(rest);
    } catch {
      sendJson(res, 400, { ok: false, error: "Invalid transport name encoding" });
      return true;
    }
    try {
      const unregistered = router.unregisterTransport(name);
      const deleted = deleteRuntimeTransportManifest(name, runtimeTransportsDir);
      sendJson(res, 200, {
        ok: true,
        unregistered,
        deleted,
        totalTransports: router.listTransports().length,
      });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
    }
    return true;
  }

  return false;
}
