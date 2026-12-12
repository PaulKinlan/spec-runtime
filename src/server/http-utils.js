import fs from "node:fs";
import path from "node:path";
import { parse } from "parse5";
import { getSavedIdlSpec, STARTER_IDL_TEMPLATES } from "../idl-studio.js";

export const MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".spec": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

export function createDefaultRuntimeConfig() {
  const state = {
    provider: undefined,
    model: undefined,
    googleApi: undefined,
    reasoning: undefined,
    mock: false,
    useCache: true,
  };
  return {
    get: () => ({ ...state }),
    update: (patch = {}) => {
      if (Object.prototype.hasOwnProperty.call(patch, "provider")) {
        const p = patch.provider ? String(patch.provider).trim().toLowerCase() : undefined;
        state.provider = p || undefined;
        if (state.provider && state.provider !== "mock") state.mock = false;
        if (state.provider === "mock") state.mock = true;
      }
      if (Object.prototype.hasOwnProperty.call(patch, "model")) {
        const m = patch.model ? String(patch.model).trim() : undefined;
        state.model = m || undefined;
      }
      if (Object.prototype.hasOwnProperty.call(patch, "googleApi")) {
        state.googleApi = patch.googleApi ? String(patch.googleApi).trim() : undefined;
      }
      if (Object.prototype.hasOwnProperty.call(patch, "reasoning")) {
        state.reasoning = patch.reasoning ? String(patch.reasoning).trim().toLowerCase() : undefined;
      }
      if (Object.prototype.hasOwnProperty.call(patch, "mock")) {
        state.mock = Boolean(patch.mock);
      }
      if (Object.prototype.hasOwnProperty.call(patch, "useCache")) {
        state.useCache = Boolean(patch.useCache);
      }
      return { ...state };
    },
  };
}

export function createDefaultOriginTrialConfig(initial = {}) {
  const state = {
    targetOrigin: initial.targetOrigin || null,
    targetUrl: initial.targetUrl || null,
    headerRules: Array.isArray(initial.headerRules) ? [...initial.headerRules] : [],
    overrideSnippet: typeof initial.overrideSnippet === "string" ? initial.overrideSnippet : "",
    updatedAt: initial.updatedAt || null,
  };
  return {
    get: () => ({ ...state, headerRules: [...state.headerRules] }),
    update: (patch = {}) => {
      if (Object.prototype.hasOwnProperty.call(patch, "targetOrigin")) {
        state.targetOrigin = patch.targetOrigin || null;
      }
      if (Object.prototype.hasOwnProperty.call(patch, "targetUrl")) {
        state.targetUrl = patch.targetUrl || null;
      }
      if (Object.prototype.hasOwnProperty.call(patch, "headerRules")) {
        state.headerRules = Array.isArray(patch.headerRules) ? [...patch.headerRules] : [];
      }
      if (Object.prototype.hasOwnProperty.call(patch, "overrideSnippet")) {
        state.overrideSnippet = typeof patch.overrideSnippet === "string" ? patch.overrideSnippet : "";
      }
      state.updatedAt = Date.now();
      return { ...state, headerRules: [...state.headerRules] };
    },
  };
}

export function readJsonBody(req, maxBytes = 8192) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

export function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(payload, null, 2));
}

function attrMap(node) {
  const out = {};
  for (const a of node.attrs || []) {
    out[String(a.name || "").toLowerCase()] = String(a.value ?? "");
  }
  return out;
}

function walkElements(node, out = []) {
  for (const child of node.childNodes || []) {
    if (child.tagName) {
      out.push(child);
      walkElements(child, out);
    }
  }
  return out;
}

export function resolveSafeFile(demosDir, relPath) {
  const base = path.resolve(demosDir);
  const resolved = path.resolve(base, relPath.replace(/^\/+/, ""));
  if (!resolved.startsWith(base + path.sep) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return null;
  }
  return resolved;
}

export function extractDemoSource(demosDir, pageParam, transportSchemas) {
  let relPath = String(pageParam || "/").split("?")[0].replace(/^\/+/, "");
  if (!relPath) relPath = "index.html";
  if (!path.extname(relPath)) relPath = `${relPath}.html`;
  const resolved = resolveSafeFile(demosDir, relPath);
  if (!resolved || !resolved.endsWith(".html")) return null;

  const rawHtml = fs.readFileSync(resolved, "utf8");
  const doc = parse(rawHtml, { sourceCodeLocationInfo: true });
  const elements = walkElements(doc);

  const specDeclarations = [];
  const authorScripts = [];

  for (const el of elements) {
    const tag = String(el.tagName || "").toLowerCase();
    const attrs = attrMap(el);
    const loc = el.sourceCodeLocation;
    const tagSnippet = loc && typeof loc.startOffset === "number" && typeof loc.endOffset === "number"
      ? rawHtml.slice(loc.startOffset, loc.endOffset)
      : null;

    if (tag === "script" && attrs.type?.trim().toLowerCase() === "text/spec") {
      const text = (el.childNodes || []).map((n) => n.value || "").join("").trim();
      specDeclarations.push({
        kind: "inline-script",
        mount: attrs["data-mount"] || null,
        transport: attrs["data-transport"] || null,
        format: attrs["data-format"] || "webidl",
        integrity: null,
        href: null,
        tagSnippet,
        content: text,
      });
    } else if (tag === "link") {
      const relTokens = (attrs.rel || "").toLowerCase().split(/\s+/).filter(Boolean);
      if (relTokens.includes("capability-spec") || relTokens.includes("spec")) {
        const href = (attrs.href || "").trim();
        let content = null;
        if (href.startsWith("/")) {
          const specFile = resolveSafeFile(demosDir, href);
          if (specFile) content = fs.readFileSync(specFile, "utf8");
        }
        specDeclarations.push({
          kind: relTokens.includes("capability-spec") ? "external-capability-spec" : "external-spec",
          mount: attrs["data-mount"] || null,
          transport: attrs["data-transport"] || "auto",
          format: attrs["data-format"] || "spec-doc",
          integrity: attrs.integrity || null,
          href,
          tagSnippet,
          content,
        });
      }
    } else if (tag === "script" && !attrs.src) {
      const body = (el.childNodes || []).map((n) => n.value || "").join("").trim();
      if (body) {
        authorScripts.push({
          type: attrs.type || "text/javascript",
          content: body,
        });
      }
    }
  }

  const usedTransports = new Set(specDeclarations.map((s) => s.transport).filter((t) => t && t !== "auto"));
  const relevantSchemas = usedTransports.size
    ? transportSchemas.filter((t) => usedTransports.has(t.name))
    : transportSchemas;

  return {
    page: `/${relPath}`,
    rawHtml,
    specDeclarations,
    authorScripts,
    transportSchemas: relevantSchemas,
  };
}

export function resolveSpecFromBody(body, savedIdlDir) {
  if (!body || typeof body !== "object") {
    const err = new Error("Request body must be a JSON object");
    err.statusCode = 400;
    throw err;
  }
  const hasInline = typeof body.idl === "string" && body.idl.trim() && typeof body.mount === "string" && body.mount.trim();
  if (!hasInline && typeof body.slug === "string" && body.slug.trim()) {
    const slug = body.slug.trim();
    const saved = getSavedIdlSpec(slug, savedIdlDir);
    if (saved) return saved;
    const tpl = STARTER_IDL_TEMPLATES.find((t) => t.slug === slug);
    if (tpl) return { ...tpl };
    const err = new Error(`Saved spec or starter template '${slug}' not found`);
    err.statusCode = 404;
    throw err;
  }
  if (hasInline) {
    return {
      slug: typeof body.slug === "string" ? body.slug.trim() : "",
      title: typeof body.title === "string" ? body.title.trim() : "",
      mount: String(body.mount).trim(),
      transport: body.transport || "auto",
      idl: String(body.idl),
      notes: typeof body.notes === "string" ? body.notes : "",
      lastSynthesis: typeof body.code === "string" && body.code.trim() ? { code: body.code } : null,
    };
  }
  const err = new Error("Request requires either 'slug' or both 'idl' and 'mount'");
  err.statusCode = 400;
  throw err;
}
