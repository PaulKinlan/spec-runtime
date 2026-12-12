import { runAiCopilot } from "../ai-copilot.js";
import {
  buildReviewRehearsal,
  computeFrictionDenominators,
  getFeaturePacket,
  listFeaturePackets,
  recordFrictionItem,
  runDxFrictionCheck,
  saveFeaturePacket,
} from "../devrel-packet.js";
import { BAKEOFF_PRESETS, runErgonomicsBakeOff } from "../ergonomics-lab.js";
import { saveIdlSpec, validateIdlSpecInput } from "../idl-studio.js";
import { runDifferentialInterop } from "../interop-lab.js";
import { runBoundaryAudit } from "../security-fuzzer.js";
import { crystallizeDesirePaths, generateEngineScaffolds } from "../spec-graduation.js";
import { buildCapabilitySuite } from "../suite-builder.js";
import {
  CSS_PRIMITIVE_PRESETS,
  PLATFORM_PRIMITIVE_BLUEPRINTS,
  buildWorkerBridgeSnippet,
  designWebPrimitive,
  synthesizeCssPrimitiveSpec,
  synthesizeElementSpec,
  validateTargetOrigin,
  verifyWorkerExposure,
} from "../surface-synthesizer.js";
import { readJsonBody, resolveSpecFromBody, sendJson } from "./http-utils.js";

export async function handleSpecLabRoutes(req, res, reqUrl, ctx) {
  const { pathname } = reqUrl;
  const {
    savedIdlDir,
    devrelPacketsDir,
    runtimeTransportsDir,
    allowHostSynthesis,
    cacheDir,
    runtimeConfig,
    originTrialConfig,
    router,
    activityBus,
    diagnosticsStore,
    resolveCodeAndTransports,
    getOriginTrialPayload,
  } = ctx;

  if (pathname === "/api/idl-interop") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    let spec;
    try {
      body = await readJsonBody(req, 65536);
      spec = resolveSpecFromBody(body, savedIdlDir);
    } catch (err) {
      sendJson(res, err?.statusCode || 400, { ok: false, error: String(err?.message || err) });
      return true;
    }
    try {
      const cfg = runtimeConfig.get();
      const result = await runDifferentialInterop(spec, {
        modelA: body.modelA || cfg,
        modelB: body.modelB || cfg,
        wptModel: body.wptModel || (cfg.mock ? { mock: true } : cfg),
        router,
        useCache: cfg.useCache !== false,
        cacheDir,
        activityBus,
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err?.message || err) });
    }
    return true;
  }

  if (pathname === "/api/idl-bakeoff/presets") {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    sendJson(res, 200, { ok: true, presets: BAKEOFF_PRESETS });
    return true;
  }

  if (pathname === "/api/idl-bakeoff") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let proposalA;
    let proposalB;
    let taskPrompt = "";
    try {
      const body = await readJsonBody(req, 131072);
      if (body.presetId) {
        const preset = BAKEOFF_PRESETS.find((p) => p.id === String(body.presetId));
        if (!preset) {
          sendJson(res, 404, { ok: false, error: `Unknown bakeoff preset '${body.presetId}'` });
          return true;
        }
        proposalA = preset.proposalA;
        proposalB = preset.proposalB;
        taskPrompt = body.taskPrompt || preset.taskPrompt;
      } else {
        proposalA = body.proposalA;
        proposalB = body.proposalB;
        taskPrompt = body.taskPrompt || "";
      }
      if (!proposalA || !proposalB) {
        sendJson(res, 400, { ok: false, error: "Bake-off requires presetId or both proposalA and proposalB" });
        return true;
      }
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      return true;
    }
    try {
      const cfg = runtimeConfig.get();
      const result = await runErgonomicsBakeOff({
        proposalA,
        proposalB,
        taskPrompt,
        router,
        llmOptions: cfg,
        cacheDir,
        activityBus,
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err?.message || err) });
    }
    return true;
  }

  if (pathname === "/api/idl-audit") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    let spec;
    try {
      body = await readJsonBody(req, 131072);
      spec = resolveSpecFromBody(body, savedIdlDir);
    } catch (err) {
      sendJson(res, err?.statusCode || 400, { ok: false, error: String(err?.message || err) });
      return true;
    }
    try {
      const { code, allowedTransports } = await resolveCodeAndTransports(spec, body);
      const audit = await runBoundaryAudit(spec, code, {
        allowedTransports,
        llmOptions: runtimeConfig.get(),
      });
      sendJson(res, 200, { ok: true, spec, allowedTransports, ...audit });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err?.message || err) });
    }
    return true;
  }

  if (pathname === "/api/idl-crystallize") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    try {
      body = await readJsonBody(req, 131072);
      if (!Array.isArray(body.discoveredCalls) || body.discoveredCalls.length === 0) {
        sendJson(res, 400, { ok: false, error: "discoveredCalls must be a non-empty array" });
        return true;
      }
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      return true;
    }
    try {
      const cfg = runtimeConfig.get();
      const result = await crystallizeDesirePaths(body.discoveredCalls, {
        slug: body.slug || "",
        title: body.title || "",
        mount: body.mount || "",
        router,
        llmOptions: cfg,
      });
      let savedSpec = null;
      if (body.save === true) {
        const validated = validateIdlSpecInput(
          {
            slug: result.slug,
            title: result.title,
            mount: result.mount,
            transport: result.transport,
            idl: result.idl,
            notes: result.notes,
            sampleTest: result.sampleTest,
            enabled: Boolean(body.enabled),
          },
          router.listTransports(),
        );
        savedSpec = saveIdlSpec(validated, savedIdlDir);
      }
      sendJson(res, 200, { ok: true, ...result, ...(savedSpec ? { savedSpec } : {}) });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err?.message || err) });
    }
    return true;
  }

  if (pathname === "/api/idl-graduate") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let spec;
    try {
      const body = await readJsonBody(req, 65536);
      spec = resolveSpecFromBody(body, savedIdlDir);
    } catch (err) {
      sendJson(res, err?.statusCode || 400, { ok: false, error: String(err?.message || err) });
      return true;
    }
    try {
      const scaffolds = generateEngineScaffolds(spec, { router });
      sendJson(res, 200, { ok: true, ...scaffolds });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err?.message || err) });
    }
    return true;
  }

  if (pathname === "/api/surface-worker-check") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    let spec;
    try {
      body = await readJsonBody(req, 131072);
      spec = resolveSpecFromBody(body, savedIdlDir);
    } catch (err) {
      sendJson(res, err?.statusCode || 400, { ok: false, error: String(err?.message || err) });
      return true;
    }
    try {
      const { code, allowedTransports } = await resolveCodeAndTransports(spec, body);
      const result = await verifyWorkerExposure(spec, code, { allowedTransports });
      let bridgeSnippet = "";
      try {
        bridgeSnippet = buildWorkerBridgeSnippet(spec.mount);
      } catch {}
      sendJson(res, 200, { ok: true, spec, ...result, bridgeSnippet });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err?.message || err) });
    }
    return true;
  }

  if (pathname === "/api/surface-css-presets") {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    sendJson(res, 200, { ok: true, presets: CSS_PRIMITIVE_PRESETS });
    return true;
  }

  if (pathname === "/api/surface-css-primitive") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    try {
      body = await readJsonBody(req, 1024 * 1024);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      return true;
    }
    try {
      const result = synthesizeCssPrimitiveSpec({
        presetId: body?.presetId,
        tagName: body?.tagName,
        mode: body?.mode,
        cssProperties: body?.cssProperties,
        shaderPreset: body?.shaderPreset,
        description: body?.description,
      });
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err) });
    }
    return true;
  }

  if (pathname === "/api/surface-blueprints") {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    sendJson(res, 200, { ok: true, blueprints: PLATFORM_PRIMITIVE_BLUEPRINTS });
    return true;
  }

  if (pathname === "/api/surface-design") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    try {
      body = await readJsonBody(req, 131072);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err), code: "InvalidJson" });
      return true;
    }
    try {
      const cfg = runtimeConfig.get();
      const result = await designWebPrimitive({
        prompt: body?.prompt || "",
        track: body?.track || "auto",
        blueprintId: body?.blueprintId || "",
        llmOptions: cfg,
        activityBus,
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      const status = err instanceof TypeError || /Unknown platform primitive/i.test(String(err?.message || "")) ? 400 : 500;
      sendJson(res, status, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
    }
    return true;
  }

  if (pathname === "/api/ai-assist") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    try {
      body = await readJsonBody(req, 262144);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err), code: "InvalidJson" });
      return true;
    }
    try {
      const cfg = runtimeConfig.get();
      const result = await runAiCopilot({
        task: body?.task || "auto",
        prompt: body?.prompt || "",
        page: body?.page || "",
        diagnosticId: body?.diagnosticId || "",
        diagnostic: body?.diagnostic || null,
        context: body?.context && typeof body.context === "object" ? body.context : {},
        router,
        diagnosticsStore,
        llmOptions: cfg,
        savedIdlDir,
        runtimeTransportsDir,
        cacheDir,
        allowHostSynthesis,
        activityBus,
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      const status = err instanceof TypeError ? 400 : 500;
      sendJson(res, status, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
    }
    return true;
  }

  if (pathname === "/api/build-suite") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    try {
      body = await readJsonBody(req, 262144);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err), code: "InvalidJson" });
      return true;
    }
    try {
      const cfg = runtimeConfig.get();
      const result = await buildCapabilitySuite({
        prompt: body?.prompt || "",
        preferredTransport: body?.preferredTransport || "auto",
        includeHostTransport: body?.includeHostTransport ?? "auto",
        saveToStudio: Boolean(body?.saveToStudio),
        router,
        llmOptions: cfg,
        cacheDir,
        savedIdlDir,
        runtimeTransportsDir,
        allowHostSynthesis,
        activityBus,
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      const status = err instanceof TypeError ? 400 : 500;
      sendJson(res, status, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
    }
    return true;
  }

  if (pathname === "/api/surface-element") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    try {
      body = await readJsonBody(req, 65536);
      if (!body.tagName || typeof body.tagName !== "string") {
        sendJson(res, 400, { ok: false, error: "tagName is required" });
        return true;
      }
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      return true;
    }
    try {
      const cfg = runtimeConfig.get();
      const result = await synthesizeElementSpec({
        tagName: body.tagName,
        attributes: body.attributes || [],
        specText: body.specText || body.behavior || "",
        transport: body.transport || "pure-js",
        router,
        llmOptions: cfg,
        activityBus,
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      const msg = String(err?.message || err);
      const status = /Invalid custom element tag|Unknown transport|cannot be combined/i.test(msg) ? 400 : 500;
      sendJson(res, status, { ok: false, error: msg });
    }
    return true;
  }

  if (pathname === "/api/devrel-packets") {
    if (req.method === "GET") {
      const packets = listFeaturePackets(devrelPacketsDir);
      sendJson(res, 200, { ok: true, packets });
      return true;
    }
    if (req.method === "POST") {
      try {
        const body = await readJsonBody(req, 1024 * 1024);
        const packet = saveFeaturePacket(body, devrelPacketsDir);
        sendJson(res, 200, {
          ok: true,
          packet,
          denominators: computeFrictionDenominators(packet.friction || []),
        });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      }
      return true;
    }
    sendJson(res, 405, { ok: false, error: "Method not allowed" });
    return true;
  }

  if (pathname.startsWith("/api/devrel-packets/")) {
    const rest = pathname.slice("/api/devrel-packets/".length);
    const frictionMatch = /^([^/]+)\/friction$/.exec(rest);
    if (frictionMatch) {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
        return true;
      }
      let slug;
      try {
        slug = decodeURIComponent(frictionMatch[1]);
      } catch {
        sendJson(res, 400, { ok: false, error: "Invalid feature packet slug encoding" });
        return true;
      }
      try {
        const body = await readJsonBody(req, 1024 * 1024);
        const result = recordFrictionItem(slug, body, devrelPacketsDir);
        activityBus?.emit?.({
          type: "devrel:friction",
          slug: result.packet.slug,
          item: result.item,
          denominators: result.denominators,
          ts: Date.now(),
        });
        sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      }
      return true;
    }

    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let slug;
    try {
      slug = decodeURIComponent(rest);
    } catch {
      sendJson(res, 400, { ok: false, error: "Invalid feature packet slug encoding" });
      return true;
    }
    try {
      const packet = getFeaturePacket(slug, devrelPacketsDir);
      if (!packet) {
        if (reqUrl.searchParams.get("optional") === "1") {
          sendJson(res, 200, {
            ok: true,
            found: false,
            packet: null,
            denominators: computeFrictionDenominators([]),
          });
          return true;
        }
        sendJson(res, 404, { ok: false, error: `Feature packet '${slug}' not found` });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        found: true,
        packet,
        denominators: computeFrictionDenominators(packet.friction || []),
      });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err) });
    }
    return true;
  }

  if (pathname === "/api/devrel-dx-check") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    try {
      body = await readJsonBody(req, 1024 * 1024);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      return true;
    }

    const rawSlug = typeof body?.slug === "string" ? body.slug.trim() : "";
    let existingPacket = null;
    if (rawSlug) {
      try {
        existingPacket = getFeaturePacket(rawSlug, devrelPacketsDir);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        return true;
      }
    }

    let spec = null;
    try {
      spec = resolveSpecFromBody(body, savedIdlDir);
    } catch (err) {
      if (!existingPacket) {
        sendJson(res, err?.statusCode || 400, { ok: false, error: String(err?.message || err) });
        return true;
      }
    }

    try {
      let dxResult;
      let rehearsal;
      if (spec) {
        const { code, allowedTransports } = await resolveCodeAndTransports(spec, body);
        dxResult = await runDxFrictionCheck(spec, code, {
          router,
          allowedTransports,
          auditResult: body.auditResult || null,
          interopResult: body.interopResult || null,
        });
        rehearsal = buildReviewRehearsal({
          spec,
          packet: existingPacket,
          dxResult,
          auditResult: body.auditResult || null,
          interopResult: body.interopResult || null,
          ergonomicsResult: body.ergonomicsResult || null,
        });
      } else {
        const friction = Array.isArray(existingPacket.friction) ? existingPacket.friction : [];
        dxResult = {
          slug: existingPacket.slug,
          mount: existingPacket.feature?.mount || "",
          checks: [],
          observedFriction: friction.filter((f) => f?.sourceClass !== "hypothesis/question"),
          hypotheses: friction.filter((f) => f?.sourceClass === "hypothesis/question"),
          denominators: computeFrictionDenominators(friction),
          durationMs: 0,
        };
        rehearsal = buildReviewRehearsal({
          spec: {
            slug: existingPacket.slug,
            title: existingPacket.feature?.name || existingPacket.slug,
            mount: existingPacket.feature?.mount || "",
          },
          packet: existingPacket,
          dxResult,
          auditResult: body.auditResult || null,
          interopResult: body.interopResult || null,
          ergonomicsResult: body.ergonomicsResult || null,
        });
      }

      let mergedPacket = existingPacket;
      if (existingPacket) {
        const nextReadiness = { ...(existingPacket.readiness || {}) };
        for (const [dim, status] of Object.entries(rehearsal.readinessUpdate || {})) {
          if (status && (status !== "unknown" || !nextReadiness[dim])) {
            nextReadiness[dim] = status;
          }
        }
        const nextHistory = [
          ...(Array.isArray(existingPacket.history) ? existingPacket.history : []),
          {
            at: new Date().toISOString(),
            kind: "dx-check",
            summary: `Ran DevRel DX check (${dxResult.checks.length} checks, ${dxResult.denominators?.inventoryTested ?? 0} tested).`,
          },
        ];
        mergedPacket = saveFeaturePacket(
          {
            ...existingPacket,
            readiness: nextReadiness,
            history: nextHistory,
          },
          devrelPacketsDir,
        );
      }

      sendJson(res, 200, { ok: true, dxResult, rehearsal, packet: mergedPacket });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err?.message || err) });
    }
    return true;
  }

  if (pathname === "/api/origin-trial") {
    if (req.method === "GET") {
      sendJson(res, 200, getOriginTrialPayload());
      return true;
    }
    if (req.method === "POST") {
      try {
        const body = await readJsonBody(req, 65536);
        const patch = {};
        const rawTarget =
          body.targetOrigin !== undefined ? body.targetOrigin : body.targetUrl !== undefined ? body.targetUrl : undefined;
        if (rawTarget !== undefined) {
          if (rawTarget === null || rawTarget === "") {
            patch.targetOrigin = null;
            patch.targetUrl = null;
          } else {
            const validated = validateTargetOrigin(String(rawTarget));
            patch.targetOrigin = validated.origin;
            patch.targetUrl = validated.url;
            router.allowedOrigins.add(validated.origin);
          }
        }
        if (Object.prototype.hasOwnProperty.call(body, "headerRules")) {
          if (!Array.isArray(body.headerRules)) {
            sendJson(res, 400, { ok: false, error: "headerRules must be an array" });
            return true;
          }
          patch.headerRules = body.headerRules;
        }
        if (Object.prototype.hasOwnProperty.call(body, "overrideSnippet")) {
          if (typeof body.overrideSnippet !== "string") {
            sendJson(res, 400, { ok: false, error: "overrideSnippet must be a string" });
            return true;
          }
          patch.overrideSnippet = body.overrideSnippet;
        }
        originTrialConfig.update(patch);
        sendJson(res, 200, getOriginTrialPayload());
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
