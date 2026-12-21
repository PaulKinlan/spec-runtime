import { executeSelfHeal } from "../diagnostics-advisor.js";
import {
  designWebApiForHfModel,
  inspectHfModel,
  runHfInference,
  searchHfHubModels,
} from "../hf-api-studio.js";
import {
  parseWebIdlContract,
  saveIdlSpec,
  validateIdlSpecInput,
} from "../idl-studio.js";
import { sha256Hex } from "../spec-parser.js";
import { verifyCustomIdlShim } from "../verifier.js";
import { readJsonBody, sendJson } from "./http-utils.js";

export async function handleHfAndDiagnosticsRoutes(req, res, reqUrl, ctx) {
  const { pathname } = reqUrl;
  const {
    runtimeConfig,
    router,
    savedIdlDir,
    runtimeTransportsDir,
    allowHostSynthesis,
    cacheDir,
    activityBus,
    diagnosticsStore,
  } = ctx;

  if (pathname === "/api/hf-models") {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    const cfg = runtimeConfig.get();
    const isMock = Boolean(cfg?.mock);
    const q = reqUrl.searchParams.get("q") || "";
    const task = reqUrl.searchParams.get("task") || "";
    const author = reqUrl.searchParams.get("author") || "";
    const sort = reqUrl.searchParams.get("sort") || "downloads";
    const direction = reqUrl.searchParams.get("direction") || "desc";
    const cursor = reqUrl.searchParams.get("cursor") || "";
    const explicitSource = reqUrl.searchParams.get("source");
    const source = explicitSource || (isMock ? "curated" : "transformers-js");
    const offlineParam = reqUrl.searchParams.get("offline");
    const offline = offlineParam === "1" || offlineParam === "true" || (isMock && source !== "curated");
    const limit = Math.max(1, Math.min(60, Number(reqUrl.searchParams.get("limit") || 30)));
    try {
      const data = await searchHfHubModels({ query: q, task, source, sort, direction, author, cursor, limit, offline });
      sendJson(res, 200, { ok: true, mockMode: isMock, ...data });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err?.message || err) });
    }
    return true;
  }

  if (pathname === "/api/hf-models/inspect") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    try {
      body = await readJsonBody(req, 65536);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      return true;
    }
    try {
      const model = await inspectHfModel(body?.modelId || "", {
        offline: Boolean(body?.offline),
      });
      sendJson(res, 200, {
        ok: true,
        model: {
          ...model,
          hasServerHfToken: Boolean(process.env.HF_TOKEN || process.env.HUGGINGFACE_HUB_TOKEN),
        },
      });
    } catch (err) {
      const status = err?.code === "InvalidHfModelId" || err instanceof TypeError ? 400 : 500;
      sendJson(res, status, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
    }
    return true;
  }

  if (pathname === "/api/hf-models/infer") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    try {
      body = await readJsonBody(req, 262144);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      return true;
    }
    try {
      const result = await runHfInference({
        modelId: body?.modelId || "",
        task: body?.task || "",
        inputs: body?.inputs,
        parameters: body?.parameters && typeof body.parameters === "object" ? body.parameters : {},
      });
      sendJson(res, 200, result);
    } catch (err) {
      const code = err?.code || "Error";
      const status =
        code === "InvalidHfModelId" || err instanceof TypeError
          ? 400
          : code === "HfAuthRequired"
            ? 401
            : code === "HfModelLoading"
              ? 503
              : 502;
      sendJson(res, status, {
        ok: false,
        error: String(err?.message || err),
        code,
        estimatedTime: err?.estimatedTime ?? null,
      });
    }
    return true;
  }

  if (pathname === "/api/hf-models/design-api") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    try {
      body = await readJsonBody(req, 262144);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      return true;
    }
    try {
      const cfg = runtimeConfig.get();
      const model = body?.model && body.model.hfId
        ? body.model
        : await inspectHfModel(body?.modelId || "", { offline: Boolean(body?.offline) });
      const designed = await designWebApiForHfModel({
        modelMeta: model,
        runtimeMode: body?.runtimeMode || "transformers-js",
        customGoal: body?.customGoal || "",
        mountOverride: body?.mountOverride || "",
        llmOptions: cfg,
      });
      const design = designed.design;
      let saved = null;
      let verification = null;

      if (body?.saveAndSynthesize !== false) {
        const validated = validateIdlSpecInput(
          {
            slug: design.slug,
            title: design.title,
            mount: design.mount,
            transport: design.transport,
            idl: design.idl,
            notes: design.notes,
            sampleTest: design.sampleTest,
            enabled: Boolean(body?.enabled),
          },
          router.listTransports(),
        );
        const idlContract = parseWebIdlContract(validated.idl, validated.mount);
        verification = await verifyCustomIdlShim(validated, design.shimCode, {
          allowedTransports: [],
          idlContract,
          router,
        });
        const specHash = sha256Hex(JSON.stringify({ mount: validated.mount, idl: validated.idl, transport: validated.transport }));
        const provenance = {
          artifactKey: `custom-idl-${validated.slug}`,
          specHash,
          mount: validated.mount,
          transport: "pure-js",
          format: "webidl",
          sourceKind: "hf-api-studio",
          slug: validated.slug,
          hfId: design.hfId,
          runtimeMode: design.runtimeMode,
          materialized: true,
          provider: "hf-api-studio",
          model: design.hfId,
          verification,
          cached: false,
          synthesisMs: 1,
        };
        saved = saveIdlSpec(
          {
            ...validated,
            lastSynthesis: {
              code: design.shimCode,
              provider: "hf-api-studio",
              model: design.hfId,
              verification,
              resolvedTransports: [],
              provenance,
            },
          },
          savedIdlDir,
        );
      }

      sendJson(res, 200, {
        ok: true,
        model: designed.model,
        design,
        spec: saved,
        code: design.shimCode,
        verification,
      });
    } catch (err) {
      const status = err?.code === "InvalidHfModelId" || err instanceof TypeError ? 400 : 500;
      sendJson(res, status, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
    }
    return true;
  }

  if (pathname === "/api/diagnostics") {
    if (req.method === "GET") {
      const snap = diagnosticsStore.getSnapshot();
      const reportId = reqUrl.searchParams.get("id") || null;
      sendJson(res, 200, {
        ok: true,
        ...snap,
        markdownReport: diagnosticsStore.formatMarkdownReport(reportId),
      });
      return true;
    }
    if (req.method === "POST") {
      let body;
      try {
        body = await readJsonBody(req, 512 * 1024);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        return true;
      }
      const recorded = Array.isArray(body?.events)
        ? diagnosticsStore.recordBatch(body.events)
        : body?.event
          ? [diagnosticsStore.record(body.event)]
          : [diagnosticsStore.record(body)];
      sendJson(res, 200, {
        ok: true,
        recorded,
        summary: diagnosticsStore.getSnapshot().summary,
      });
      return true;
    }
    if (req.method === "DELETE") {
      diagnosticsStore.clear();
      sendJson(res, 200, { ok: true, summary: diagnosticsStore.getSnapshot().summary });
      return true;
    }
    sendJson(res, 405, { ok: false, error: "Method not allowed" });
    return true;
  }

  if (pathname === "/api/diagnostics/heal") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return true;
    }
    let body;
    try {
      body = await readJsonBody(req, 131072);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message || err) });
      return true;
    }
    try {
      const diag = body?.diagnosticId ? diagnosticsStore.getById(body.diagnosticId) : body?.diagnostic || null;
      const cfg = runtimeConfig.get();
      const result = await executeSelfHeal({
        diagnostic: diag,
        actionKind: body?.actionKind || "advise-fix",
        origin: body?.origin || diag?.origin || "",
        transport: body?.transport || diag?.transport || "",
        slug: body?.slug || "",
        mount: body?.mount || diag?.mount || "",
        router,
        savedIdlDir,
        runtimeTransportsDir,
        allowHostSynthesis,
        cacheDir,
        llmOptions: cfg,
        activityBus,
      });
      sendJson(res, 200, result);
    } catch (err) {
      const status = err?.code === "HostSynthesisDisabled" ? 403 : err instanceof TypeError ? 400 : 500;
      sendJson(res, status, { ok: false, error: String(err?.message || err), code: err?.code || "Error" });
    }
    return true;
  }

  return false;
}
