import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { parseWebIdlContract } from "./idl-studio.js";
import { IDE_DEMO_STARTERS, SHARED_APP_CSS_BASE } from "./templates/ide-starters.js";

export { IDE_DEMO_STARTERS };
import {
  createModelInstance,
  resolveProvider,
  resolveSynthesisReasoning,
  streamModelText,
  stripCodeFences,
} from "./llm-bridge.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_IDE_DEMOS_DIR = path.join(ROOT, ".cache", "ide-demos");

export const IDE_DEMO_API_STYLES = Object.freeze(["proxy", "spec"]);
export const IDE_DEMO_MAX_FIELD_BYTES = 64 * 1024;
export const FORBIDDEN_DOM_SINK_RE = /\b(innerHTML|outerHTML|insertAdjacentHTML)\b/;

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_TITLE_CHARS = 200;
const MAX_DESCRIPTION_BYTES = 2048;
const MAX_PROMPT_CHARS = 8192;

function deepFreeze(value) {
  if (!value || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

function makeCodedError(Ctor, code, message, extra = null) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  if (extra && typeof extra === "object") {
    Object.assign(err, extra);
  }
  return err;
}

function assertValidDemoId(rawId) {
  if (typeof rawId !== "string") {
    throw makeCodedError(
      TypeError,
      "InvalidDemoId",
      "Demo id must be a string matching /^[a-z0-9][a-z0-9-]{0,63}$/",
    );
  }
  if (rawId.includes("..") || rawId.includes("/") || rawId.includes("\\")) {
    throw makeCodedError(
      Error,
      "PathEscapeError",
      `Demo id '${rawId}' contains disallowed path traversal characters`,
    );
  }
  const clean = rawId.trim();
  if (!SLUG_RE.test(clean) || clean !== rawId) {
    throw makeCodedError(
      TypeError,
      "InvalidDemoId",
      `Demo id '${rawId}' must match /^[a-z0-9][a-z0-9-]{0,63}$/`,
    );
  }
  return clean;
}

function assertBoundedString(value, fieldName, maxBytes = IDE_DEMO_MAX_FIELD_BYTES) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw makeCodedError(
      TypeError,
      "InvalidDemoInput",
      `Demo field '${fieldName}' must be a string`,
    );
  }
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes > maxBytes) {
    throw makeCodedError(
      RangeError,
      "FieldTooLarge",
      `Demo field '${fieldName}' (${bytes} bytes) exceeds ${maxBytes} byte limit`,
    );
  }
  return value;
}

function assertZeroForbiddenDomSinks(jsSource) {
  const match = FORBIDDEN_DOM_SINK_RE.exec(String(jsSource || ""));
  if (match) {
    throw makeCodedError(
      Error,
      "ForbiddenDomSink",
      `Generated or saved demo JS must not use '${match[1]}'; use document.createElement, textContent, and replaceChildren instead`,
      { sink: match[1] },
    );
  }
}

export function validateIdeDemoInput(demo) {
  if (!demo || typeof demo !== "object" || Array.isArray(demo)) {
    throw makeCodedError(TypeError, "InvalidDemoInput", "Demo input must be a plain object");
  }

  const id = assertValidDemoId(demo.id);

  if (typeof demo.title !== "string" || !demo.title.trim()) {
    throw makeCodedError(TypeError, "InvalidDemoInput", "Demo 'title' must be a non-empty string");
  }
  const title = demo.title.trim();
  if (title.length > MAX_TITLE_CHARS) {
    throw makeCodedError(
      RangeError,
      "FieldTooLarge",
      `Demo 'title' (${title.length} chars) exceeds ${MAX_TITLE_CHARS} character limit`,
    );
  }

  const description = assertBoundedString(
    demo.description ?? "",
    "description",
    MAX_DESCRIPTION_BYTES,
  ).trim();

  const rawApiStyle = demo.apiStyle === undefined ? "proxy" : demo.apiStyle;
  if (typeof rawApiStyle !== "string" || !IDE_DEMO_API_STYLES.includes(rawApiStyle)) {
    throw makeCodedError(
      TypeError,
      "InvalidApiStyle",
      `Demo 'apiStyle' must be one of [${IDE_DEMO_API_STYLES.join(", ")}] (got '${String(rawApiStyle)}')`,
    );
  }
  const apiStyle = rawApiStyle;

  const specHtml = assertBoundedString(demo.specHtml ?? "", "specHtml", IDE_DEMO_MAX_FIELD_BYTES);
  const html = assertBoundedString(demo.html ?? "", "html", IDE_DEMO_MAX_FIELD_BYTES);
  const css = assertBoundedString(demo.css ?? "", "css", IDE_DEMO_MAX_FIELD_BYTES);
  const js = assertBoundedString(demo.js ?? "", "js", IDE_DEMO_MAX_FIELD_BYTES);

  assertZeroForbiddenDomSinks(js);

  return {
    id,
    title,
    description,
    apiStyle,
    specHtml,
    html,
    css,
    js,
  };
}

function savedDemoPath(id, dir = DEFAULT_IDE_DEMOS_DIR) {
  const safeId = assertValidDemoId(id);
  const resolvedDir = path.resolve(dir);
  const filePath = path.resolve(resolvedDir, `${safeId}.json`);
  if (!filePath.startsWith(resolvedDir + path.sep)) {
    throw makeCodedError(
      Error,
      "PathEscapeError",
      `Resolved path escapes IDE demos directory for id '${safeId}'`,
    );
  }
  return filePath;
}

export function listIdeDemos(dir = DEFAULT_IDE_DEMOS_DIR) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, entry), "utf8"));
      if (parsed && typeof parsed === "object" && typeof parsed.id === "string") {
        out.push(parsed);
      }
    } catch {}
  }
  return out.sort(
    (a, b) => Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0),
  );
}

export function getIdeDemo(id, dir = DEFAULT_IDE_DEMOS_DIR) {
  const filePath = savedDemoPath(id, dir);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function saveIdeDemo(demo, dir = DEFAULT_IDE_DEMOS_DIR) {
  const validated = validateIdeDemoInput(demo);
  const filePath = savedDemoPath(validated.id, dir);
  const existing = getIdeDemo(validated.id, dir);
  const now = Date.now();

  const record = {
    ...(existing || {}),
    ...validated,
    createdAt: existing?.createdAt || demo.createdAt || now,
    updatedAt: now,
  };

  if (typeof demo.prompt === "string" && demo.prompt.trim()) {
    record.prompt = demo.prompt.trim().slice(0, MAX_PROMPT_CHARS);
  }
  if (typeof demo.provider === "string" && demo.provider.trim()) {
    record.provider = demo.provider.trim();
  }
  if (typeof demo.model === "string" && demo.model.trim()) {
    record.model = demo.model.trim();
  }
  if (Array.isArray(demo.transportsUsed)) {
    record.transportsUsed = demo.transportsUsed.map((t) => String(t)).slice(0, 32);
  }

  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(record, null, 2), "utf8");
  return record;
}

export function deleteIdeDemo(id, dir = DEFAULT_IDE_DEMOS_DIR) {
  const filePath = savedDemoPath(id, dir);
  if (!fs.existsSync(filePath)) return false;
  fs.unlinkSync(filePath);
  return true;
}

function escapeHtmlText(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function sanitizeSpecHtmlForHead(specHtml) {
  const trimmed = String(specHtml || "").trim();
  if (!trimmed) return "";
  if (/<script\b/i.test(trimmed)) {
    return trimmed.replace(
      /(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi,
      (_full, openTag, body, closeTag) => {
        const safeBody = String(body || "").replace(/<\/script/gi, "<\\/script");
        return `${openTag}${safeBody}${closeTag}`;
      },
    );
  }
  const safeIdl = trimmed.replace(/<\/script/gi, "<\\/script");
  return `<script type="text/spec" data-format="webidl">\n${safeIdl}\n</script>`;
}

export function exportStandaloneIdeHtml(demo) {
  const validated = validateIdeDemoInput(demo);
  const title = escapeHtmlText(validated.title);
  const descriptionMeta = validated.description
    ? `\n  <meta name="description" content="${escapeHtmlText(validated.description)}" />`
    : "";
  const specBlock = sanitizeSpecHtmlForHead(validated.specHtml);
  const headSpec = specBlock ? `\n  ${specBlock.replace(/\n/g, "\n  ")}` : "";
  const safeCss = validated.css.replace(/<\/style/gi, "<\\/style");
  const safeJs = validated.js.replace(/<\/script/gi, "<\\/script");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />${descriptionMeta}
  <title>${title}</title>${headSpec}
  <style>
${safeCss}
  </style>
</head>
<body>
${validated.html}
  <script type="module">
${safeJs}
  </script>
</body>
</html>
`;
}

function slugifyPrompt(prompt, fallback = "ide-demo") {
  const stopWords = new Set([
    "a",
    "an",
    "the",
    "build",
    "create",
    "make",
    "demo",
    "app",
    "mini",
    "using",
    "with",
    "that",
    "for",
    "and",
    "to",
    "of",
    "in",
    "on",
    "my",
    "me",
    "show",
  ]);
  const tokens = String(prompt || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const filtered = tokens.filter((tok) => !stopWords.has(tok));
  const chosen = (filtered.length > 0 ? filtered : tokens).slice(0, 5).join("-");
  const cleaned = chosen.replace(/^-+|-+$/g, "").slice(0, 64);
  if (cleaned && SLUG_RE.test(cleaned)) return cleaned;
  return fallback;
}

function toCamelCase(slug) {
  const parts = String(slug || "customApi")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "customApi";
  const out = parts
    .map((part, idx) => (idx === 0 ? part : part[0].toUpperCase() + part.slice(1)))
    .join("");
  return /^[a-z]/.test(out) ? out : `api${out[0].toUpperCase()}${out.slice(1)}`;
}

function toPascalCase(slug) {
  const camel = toCamelCase(slug);
  return camel[0].toUpperCase() + camel.slice(1);
}

function extractFirstMethodFromSchema(schema) {
  if (!schema || typeof schema !== "object") return "read";
  if (Array.isArray(schema.methods) && schema.methods.length > 0 && typeof schema.methods[0] === "string") {
    return schema.methods[0];
  }
  const text = String(schema.schemaText || "");
  const m = /call\(\s*["'][^"']+["']\s*,\s*["']([A-Za-z_$][A-Za-z0-9_$]*)["']/.exec(text);
  return m ? m[1] : "read";
}

function getLiveTransportSchemas(router) {
  if (!router || typeof router.listTransportSchemas !== "function") return [];
  const raw = router.listTransportSchemas();
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item && typeof item.name === "string")
    .map((item) => ({
      name: item.name,
      schemaVersion: item.schemaVersion ?? 1,
      description: String(item.description || "").trim(),
      schemaText: String(item.schemaText || "").trim(),
    }));
}

function findMatchingHostTransport(prompt, schemas) {
  const hostSchemas = schemas.filter((s) => s.name.startsWith("host-"));
  if (hostSchemas.length === 0) return null;
  const lowerPrompt = String(prompt || "").toLowerCase();

  for (const schema of hostSchemas) {
    if (lowerPrompt.includes(schema.name.toLowerCase())) {
      return schema;
    }
    const stripped = schema.name.replace(/^host-/, "");
    if (stripped.length >= 3 && lowerPrompt.includes(stripped.replace(/-/g, " "))) {
      return schema;
    }
  }

  let best = null;
  let bestScore = 0;
  const promptWords = new Set(
    lowerPrompt
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter((w) => w.length >= 3),
  );

  for (const schema of hostSchemas) {
    const schemaTokens = `${schema.name.replace(/^host-/, "")} ${schema.description}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter((w) => w.length >= 3);
    let score = 0;
    for (const tok of new Set(schemaTokens)) {
      if (promptWords.has(tok)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = schema;
    }
  }

  return bestScore > 0 ? best : null;
}

function buildSpecBlock({ mount, transport, interfaceName, methodName, paramDecl = "" }) {
  const idl = [
    "[Exposed=Window]",
    `interface ${interfaceName} {`,
    `  Promise<object> ${methodName}(${paramDecl});`,
    "};",
  ].join("\n");
  return `<script type="text/spec" data-mount="${mount}" data-transport="${transport}" data-format="webidl">\n${idl}\n</script>`;
}

function buildSpecVariantFromStarter(starter, { transport, mount, interfaceName, methodName, callExpr, paramDecl = "" }) {
  const specHtml = buildSpecBlock({ mount, transport, interfaceName, methodName, paramDecl });
  return {
    id: `${starter.id}-spec`,
    title: `${starter.title} (Spec Mode)`,
    description: `${starter.description} Declares ${mount} via <script type="text/spec"> backed by ${transport}.`,
    apiStyle: "spec",
    specHtml,
    html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>${escapeHtmlText(starter.title)} (Spec Mode)</h1>
        <p class="subtitle">Uses declarative WebIDL mounted at ${escapeHtmlText(mount)} over ${escapeHtmlText(transport)}.</p>
      </div>
      <span class="badge ok mono">${escapeHtmlText(transport)}</span>
    </div>
  </section>
  <section class="card">
    <div class="row">
      <button type="button" id="invoke-spec-btn">Invoke ${escapeHtmlText(mount)}.${escapeHtmlText(methodName)}()</button>
    </div>
    <p class="status-line" id="spec-status" style="margin-top: 10px;">Ready to invoke ${escapeHtmlText(mount)}.</p>
  </section>
  <section class="card">
    <h2>Live Response</h2>
    <pre class="mono output-box" id="spec-output">No calls yet.</pre>
  </section>
</main>`,
    css: `${SHARED_APP_CSS_BASE}
.output-box {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  background: var(--panel-alt);
  border: 1px solid var(--border);
  overflow-x: auto;
  font-size: 0.84rem;
}`,
    js: `const invokeBtn = document.getElementById("invoke-spec-btn");
const statusEl = document.getElementById("spec-status");
const outputEl = document.getElementById("spec-output");

async function runSpecCall() {
  statusEl.textContent = "Calling ${mount}.${methodName}()...";
  try {
    const result = await ${callExpr};
    outputEl.textContent = JSON.stringify(result, null, 2);
    statusEl.textContent = "Spec capability call completed.";
  } catch (err) {
    outputEl.textContent = String(err?.message || err);
    statusEl.textContent = "Spec capability call failed.";
  }
}

invokeBtn.addEventListener("click", () => runSpecCall());
runSpecCall();`,
  };
}

function buildHostTransportMockDemo({ prompt, apiStyle, hostSchema, schemas }) {
  const shortSlug = hostSchema.name.replace(/^host-/, "");
  const camelName = toCamelCase(shortSlug);
  const ifaceName = `${toPascalCase(shortSlug)}Capability`;
  const methodName = extractFirstMethodFromSchema(hostSchema);
  const id = slugifyPrompt(`${shortSlug}-${apiStyle}`, `${shortSlug}-demo`);
  const title = `${toPascalCase(shortSlug)} Live Workbench`;
  const description = `Interactive workbench wired to runtime host transport '${hostSchema.name}' (${hostSchema.description || "custom host capability"}).`;

  const specHtml =
    apiStyle === "spec"
      ? buildSpecBlock({
          mount: `navigator.${camelName}`,
          transport: hostSchema.name,
          interfaceName: ifaceName,
          methodName,
          paramDecl: "optional object params = {}",
        })
      : "";

  const isDns = hostSchema.name === "host-dns-lookup" || /\bdns\b/i.test(hostSchema.name);
  const proxyCallExpr = isDns
    ? `window.network.dns.lookup(inputVal || "example.com")`
    : `window.api.${camelName}.${methodName}(payload)`;
  const specCallExpr = isDns
    ? `navigator.${camelName}.${methodName}({ hostname: inputVal || "example.com", recordType: "A" })`
    : `navigator.${camelName}.${methodName}(payload)`;
  const callExpr = apiStyle === "spec" ? specCallExpr : proxyCallExpr;
  const liveHostNames = schemas.filter((s) => s.name.startsWith("host-")).map((s) => s.name);

  return {
    demo: {
      id,
      title,
      description,
      apiStyle,
      specHtml,
      html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>${escapeHtmlText(title)}</h1>
        <p class="subtitle">${escapeHtmlText(hostSchema.description || prompt)}</p>
      </div>
      <span class="badge ok mono">${escapeHtmlText(hostSchema.name)}</span>
    </div>
  </section>

  <section class="card">
    <form id="host-form" class="row">
      <label for="host-arg-input">${isDns ? "Hostname" : "Input JSON / Token"}</label>
      <input id="host-arg-input" value="${isDns ? "example.com" : ""}" placeholder="${isDns ? "example.com" : '{"sample": true}'}" />
      <button type="submit">Call ${escapeHtmlText(methodName)}()</button>
    </form>
    <p class="status-line" id="host-status" style="margin-top: 8px;">Bound to live transport ${escapeHtmlText(hostSchema.name)} (${escapeHtmlText(apiStyle)} mode).</p>
  </section>

  <section class="card">
    <h2>Active Host Transports</h2>
    <div class="row" id="host-transport-chips"></div>
  </section>

  <section class="card">
    <h2>Result</h2>
    <pre class="mono output-box" id="host-output">Waiting for invocation...</pre>
  </section>
</main>`,
      css: `${SHARED_APP_CSS_BASE}
#host-arg-input { flex: 1 1 220px; }
.output-box {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  background: var(--panel-alt);
  border: 1px solid var(--border);
  overflow-x: auto;
  font-size: 0.84rem;
}`,
      js: `const LIVE_HOST_TRANSPORTS = ${JSON.stringify(liveHostNames)};
const TARGET_TRANSPORT = ${JSON.stringify(hostSchema.name)};
const form = document.getElementById("host-form");
const argInput = document.getElementById("host-arg-input");
const statusEl = document.getElementById("host-status");
const outputEl = document.getElementById("host-output");
const chipRow = document.getElementById("host-transport-chips");

function renderTransportChips() {
  const chips = LIVE_HOST_TRANSPORTS.map((name) => {
    const span = document.createElement("span");
    span.className = \`badge mono\${name === TARGET_TRANSPORT ? " ok" : ""}\`;
    span.textContent = name;
    return span;
  });
  chipRow.replaceChildren(...chips);
}

async function invokeTransport() {
  const inputVal = argInput.value.trim();
  let payload = {};
  if (inputVal) {
    try {
      payload = JSON.parse(inputVal);
    } catch {
      payload = { input: inputVal };
    }
  }
  statusEl.textContent = \`Invoking \${TARGET_TRANSPORT}.${methodName}()...\`;
  try {
    const res = await ${callExpr};
    outputEl.textContent = JSON.stringify(res, null, 2);
    statusEl.textContent = \`Call to \${TARGET_TRANSPORT}.${methodName}() succeeded.\`;
  } catch (err) {
    outputEl.textContent = String(err?.message || err);
    statusEl.textContent = \`Call failed: \${err?.message || String(err)}\`;
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  invokeTransport();
});

renderTransportChips();
invokeTransport();`,
    },
    matchedTransports: [hostSchema.name],
  };
}

function buildGenericMockDemo({ prompt, apiStyle, schemas }) {
  const id = slugifyPrompt(prompt, "custom-api-workbench");
  const camelName = toCamelCase(id);
  const ifaceName = `${toPascalCase(id)}Workbench`;
  const cleanPrompt = String(prompt || "").trim();
  const titleWords = id
    .split("-")
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
  const title = `${titleWords} Workbench`;

  const hostSchemas = schemas.filter((s) => s.name.startsWith("host-"));
  const selectedSchema = hostSchemas[0] || schemas[0] || null;
  const selectedTransport = selectedSchema?.name || "pure-js";
  const selectedMethod = selectedSchema ? extractFirstMethodFromSchema(selectedSchema) : "inspect";
  const allTransportNames = schemas.map((s) => s.name);

  const specHtml =
    apiStyle === "spec"
      ? buildSpecBlock({
          mount: `navigator.${camelName}`,
          transport: selectedTransport,
          interfaceName: ifaceName,
          methodName: selectedMethod,
          paramDecl: "optional object options = {}",
        })
      : "";

  const proxyCall = selectedSchema
    ? `window.api.${toCamelCase(selectedSchema.name.replace(/^(?:host|os|macos|win|linux)-/, ""))}.${selectedMethod}({ query })`
    : `window.api.${camelName}.run({ query })`;
  const specCall = `navigator.${camelName}.${selectedMethod}({ query })`;

  return {
    demo: {
      id,
      title,
      description: `Generated ${apiStyle}-mode workbench for prompt: ${cleanPrompt.slice(0, 140)}`,
      apiStyle,
      specHtml,
      html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>${escapeHtmlText(title)}</h1>
        <p class="subtitle">${escapeHtmlText(cleanPrompt)}</p>
      </div>
      <span class="badge ok mono">${escapeHtmlText(apiStyle)} mode</span>
    </div>
  </section>

  <section class="card">
    <form id="workbench-form" class="row">
      <label for="query-input">Prompt Input</label>
      <input id="query-input" value="${escapeHtmlText(id)}" />
      <button type="submit">Run Capability</button>
    </form>
    <p class="status-line" id="workbench-status" style="margin-top: 8px;">Ready to execute ${escapeHtmlText(selectedTransport)}.</p>
  </section>

  <section class="card">
    <h2>Detected Runtime Transports</h2>
    <div class="row" id="transport-list"></div>
  </section>

  <section class="card">
    <h2>Response Payload</h2>
    <pre class="mono output-box" id="workbench-output">Waiting for run...</pre>
  </section>
</main>`,
      css: `${SHARED_APP_CSS_BASE}
#query-input { flex: 1 1 220px; }
.output-box {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  background: var(--panel-alt);
  border: 1px solid var(--border);
  overflow-x: auto;
  font-size: 0.84rem;
}`,
      js: `const AVAILABLE_TRANSPORTS = ${JSON.stringify(allTransportNames)};
const form = document.getElementById("workbench-form");
const queryInput = document.getElementById("query-input");
const statusEl = document.getElementById("workbench-status");
const outputEl = document.getElementById("workbench-output");
const transportList = document.getElementById("transport-list");

function renderTransports() {
  if (AVAILABLE_TRANSPORTS.length === 0) {
    const empty = document.createElement("span");
    empty.className = "badge";
    empty.textContent = "pure-js (no host transports mounted)";
    transportList.replaceChildren(empty);
    return;
  }
  const nodes = AVAILABLE_TRANSPORTS.map((name) => {
    const span = document.createElement("span");
    span.className = \`badge mono\${name.startsWith("host-") ? " ok" : ""}\`;
    span.textContent = name;
    return span;
  });
  transportList.replaceChildren(...nodes);
}

async function runQuery() {
  const query = queryInput.value.trim() || ${JSON.stringify(id)};
  statusEl.textContent = \`Running query '\${query}'...\`;
  try {
    const res = await ${apiStyle === "spec" ? specCall : proxyCall};
    outputEl.textContent = JSON.stringify(res, null, 2);
    statusEl.textContent = "Capability call completed.";
  } catch (err) {
    outputEl.textContent = String(err?.message || err);
    statusEl.textContent = \`Capability call failed: \${err?.message || String(err)}\`;
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  runQuery();
});

renderTransports();
runQuery();`,
    },
    matchedTransports: selectedSchema ? [selectedSchema.name] : [],
  };
}

function generateMockIdeDemo({ prompt, apiStyle, schemas }) {
  const lower = String(prompt || "").toLowerCase();
  const byId = new Map(IDE_DEMO_STARTERS.map((s) => [s.id, s]));
  const availableNames = new Set(schemas.map((s) => s.name));

  // 1. Direct match against any dynamically hot-registered host-* transport (excluding generic DNS handled below unless explicitly requested)
  const matchedHost = findMatchingHostTransport(prompt, schemas);
  if (matchedHost && matchedHost.name !== "host-dns-lookup") {
    return buildHostTransportMockDemo({ prompt, apiStyle, hostSchema: matchedHost, schemas });
  }

  // 2. DNS / domain lookup prompts
  if (/\b(dns|domain|hostname|nslookup|dig|mx|aaaa|txt\s+record|resolver)\b/i.test(lower)) {
    const dnsStarter = byId.get("dns-inspector");
    const dnsTransport = availableNames.has("host-dns-lookup")
      ? "host-dns-lookup"
      : availableNames.has("os-continuity-network")
        ? "os-continuity-network"
        : "pure-js";
    if (apiStyle === "spec") {
      return {
        demo: buildSpecVariantFromStarter(dnsStarter, {
          transport: dnsTransport,
          mount: "navigator.dnsInspector",
          interfaceName: "DnsInspector",
          methodName: "lookup",
          paramDecl: 'DOMString hostname, optional object options = {}',
          callExpr: 'navigator.dnsInspector.lookup("example.com", { recordType: "A" })',
        }),
        matchedTransports: dnsTransport === "pure-js" ? [] : [dnsTransport],
      };
    }
    const hostList = schemas.filter((s) => s.name.startsWith("host-")).map((s) => s.name);
    const jsWithBanner =
      hostList.length > 0
        ? `// Live host transports detected: ${hostList.join(", ")}\n${dnsStarter.js}`
        : dnsStarter.js;
    return {
      demo: {
        id: dnsStarter.id,
        title: dnsStarter.title,
        description: dnsStarter.description,
        apiStyle: "proxy",
        specHtml: "",
        html: dnsStarter.html,
        css: dnsStarter.css,
        js: jsWithBanner,
      },
      matchedTransports: [
        ...(availableNames.has("host-dns-lookup") ? ["host-dns-lookup"] : []),
        ...(availableNames.has("os-continuity-network") ? ["os-continuity-network"] : []),
      ],
    };
  }

  // 3. Haptic / beat / rhythm / bpm / synth prompts
  if (/\b(haptic|haptics|beat|rhythm|bpm|synth|tactile|drum|pad|heart\s*rate)\b/i.test(lower)) {
    const starter = byId.get("haptic-bpm-pad");
    if (apiStyle === "spec") {
      return {
        demo: buildSpecVariantFromStarter(starter, {
          transport: availableNames.has("macos-haptics") ? "macos-haptics" : "pure-js",
          mount: "navigator.hapticPad",
          interfaceName: "HapticPad",
          methodName: "pulse",
          paramDecl: 'optional DOMString pattern = "alignment"',
          callExpr: 'navigator.hapticPad.pulse("alignment")',
        }),
        matchedTransports: availableNames.has("macos-haptics") ? ["macos-haptics"] : [],
      };
    }
    return {
      demo: {
        id: starter.id,
        title: starter.title,
        description: starter.description,
        apiStyle: "proxy",
        specHtml: "",
        html: starter.html,
        css: starter.css,
        js: starter.js,
      },
      matchedTransports: ["macos-haptics", "ble-gatt", "macos-thermal"].filter((t) =>
        availableNames.has(t),
      ),
    };
  }

  // 4. Ambient / timer / focus / pomodoro / presence / dnd prompts
  if (/\b(ambient|lux|light|timer|pomodoro|focus|dnd|presence|do\s+not\s+disturb)\b/i.test(lower)) {
    const starter = byId.get("ambient-focus-timer");
    if (apiStyle === "spec") {
      return {
        demo: buildSpecVariantFromStarter(starter, {
          transport: availableNames.has("macos-ambient-light") ? "macos-ambient-light" : "pure-js",
          mount: "navigator.ambientFocus",
          interfaceName: "AmbientFocus",
          methodName: "read",
          callExpr: "navigator.ambientFocus.read()",
        }),
        matchedTransports: availableNames.has("macos-ambient-light") ? ["macos-ambient-light"] : [],
      };
    }
    return {
      demo: {
        id: starter.id,
        title: starter.title,
        description: starter.description,
        apiStyle: "proxy",
        specHtml: "",
        html: starter.html,
        css: starter.css,
        js: starter.js,
      },
      matchedTransports: ["macos-ambient-light", "os-presence"].filter((t) =>
        availableNames.has(t),
      ),
    };
  }

  // 5. Desktop / dock / notification / hotkey / build / hud prompts
  if (/\b(desktop|dock|notification|toast|hotkey|build|hud|accelerator|budget)\b/i.test(lower)) {
    const starter = byId.get("desktop-build-hud");
    if (apiStyle === "spec") {
      return {
        demo: buildSpecVariantFromStarter(starter, {
          transport: availableNames.has("os-desktop-shell") ? "os-desktop-shell" : "pure-js",
          mount: "navigator.buildHud",
          interfaceName: "BuildHudShell",
          methodName: "getShellState",
          callExpr: "navigator.buildHud.getShellState()",
        }),
        matchedTransports: availableNames.has("os-desktop-shell") ? ["os-desktop-shell"] : [],
      };
    }
    return {
      demo: {
        id: starter.id,
        title: starter.title,
        description: starter.description,
        apiStyle: "proxy",
        specHtml: "",
        html: starter.html,
        css: starter.css,
        js: starter.js,
      },
      matchedTransports: ["os-desktop-shell", "os-accelerator"].filter((t) =>
        availableNames.has(t),
      ),
    };
  }

  // 6. Vision / OCR / translate / scratchpad / summarize / file workspace prompts
  if (/\b(vision|ocr|translat|summar|scratchpad|workspace|finder|analyze\s+text|local\s+ai)\b/i.test(lower)) {
    const starter = byId.get("local-ai-scratchpad");
    if (apiStyle === "spec") {
      return {
        demo: buildSpecVariantFromStarter(starter, {
          transport: availableNames.has("os-local-ai-vision") ? "os-local-ai-vision" : "pure-js",
          mount: "navigator.localScratchpad",
          interfaceName: "LocalScratchpad",
          methodName: "analyzeText",
          paramDecl: "DOMString text",
          callExpr: 'navigator.localScratchpad.analyzeText("Local spec runtime analysis check.")',
        }),
        matchedTransports: availableNames.has("os-local-ai-vision") ? ["os-local-ai-vision"] : [],
      };
    }
    return {
      demo: {
        id: starter.id,
        title: starter.title,
        description: starter.description,
        apiStyle: "proxy",
        specHtml: "",
        html: starter.html,
        css: starter.css,
        js: starter.js,
      },
      matchedTransports: ["os-local-ai-vision", "os-file-workspace"].filter((t) =>
        availableNames.has(t),
      ),
    };
  }

  // 7. Generic custom workbench incorporating user prompt tokens and live router schemas
  return buildGenericMockDemo({ prompt, apiStyle, schemas });
}

function buildCanonicalSpecHtml(specContext) {
  const mount = String(specContext?.mount || "").trim() || "navigator.customApi";
  const transport = String(specContext?.transport || "auto").trim() || "auto";
  const idl = String(specContext?.idl || "").trim();
  const notes = String(specContext?.notes || "").trim();
  const bodyLines = idl ? [idl] : [`[Exposed=Window]\ninterface CustomCapability { Promise<object> read(); };`];
  if (notes) {
    bodyLines.push("", "Notes:", notes);
  }
  const openTag = "<" + 'script type="text/spec"';
  const closeTag = "</" + "script>";
  return [
    openTag,
    `        data-mount="${mount}"`,
    `        data-transport="${transport}"`,
    '        data-format="webidl">',
    bodyLines.join("\n"),
    closeTag,
  ].join("\n");
}

function buildMethodParamHints(idlText, enums = [], dictionaries = []) {
  const enumMap = new Map((enums || []).map((e) => [e.name, e.values || []]));
  const dictMap = new Map((dictionaries || []).map((d) => [d.name, d.fields || []]));

  function parseSeqItemType(rawType) {
    const m = /^sequence\s*<\s*([^>]+?)\s*>$/i.exec(String(rawType || "").trim());
    return m ? m[1].replace(/[?]+$/, "").trim() : null;
  }

  function resolveFieldSchema(rawField, depth = 0) {
    const type = String(rawField?.type || "any").replace(/[?]+$/, "").trim();
    const cleanDefault = String(rawField?.defaultValue ?? rawField?.defaultRaw ?? "").replace(/^["']|["']$/g, "");
    const enumValues = enumMap.get(type) || null;
    const seqItemType = parseSeqItemType(type);
    const seqItemEnumValues = seqItemType ? (enumMap.get(seqItemType) || null) : null;
    const rawDictFields = depth < 2 && dictMap.has(type) ? dictMap.get(type) : null;
    const rawSeqDictFields = depth < 2 && seqItemType && dictMap.has(seqItemType) ? dictMap.get(seqItemType) : null;

    const filterFields = (fields) =>
      fields
        .filter((f) => !/\bAbortSignal\b/i.test(String(f?.type || "")))
        .map((f) => resolveFieldSchema(f, depth + 1));

    return {
      name: String(rawField?.name || "arg"),
      type,
      required: Boolean(rawField?.required),
      optional: Boolean(rawField?.optional || !rawField?.required),
      defaultRaw: cleanDefault,
      enumValues,
      seqItemType,
      seqItemEnumValues,
      dictFields: rawDictFields ? filterFields(rawDictFields) : null,
      seqItemDictFields: rawSeqDictFields ? filterFields(rawSeqDictFields) : null,
    };
  }

  const hints = {};
  const re = /(?:static\s+)?(?:[A-Za-z0-9_<>\[\]?]+\s+)+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([^)]*)\)\s*;/g;
  for (const m of String(idlText || "").matchAll(re)) {
    const methodName = m[1];
    const paramsRaw = m[2].trim();
    const params = [];
    if (paramsRaw) {
      for (const rawPart of paramsRaw.split(",")) {
        const clean = rawPart.trim();
        if (!clean) continue;
        const eqIdx = clean.indexOf("=");
        const lhs = (eqIdx >= 0 ? clean.slice(0, eqIdx) : clean).replace(/^\s*optional\s+/i, "").trim();
        const defaultRaw = eqIdx >= 0 ? clean.slice(eqIdx + 1).trim() : "";
        const tokens = lhs.split(/\s+/);
        const paramName = tokens.pop() || "arg";
        const paramType = tokens.join(" ").replace(/[?]+$/, "");
        const isOptional = /\boptional\b/i.test(clean) || eqIdx >= 0;
        params.push(
          resolveFieldSchema(
            {
              name: paramName,
              type: paramType,
              required: !isOptional,
              optional: isOptional,
              defaultValue: defaultRaw,
            },
            0,
          ),
        );
      }
    }
    hints[methodName] = params;
  }
  return hints;
}

function canCompileAsyncBody(source) {
  const code = String(source || "").trim();
  if (!code) return false;
  try {
    new vm.Script(`async function __checkSample(console) {\n${code}\n}`);
    return true;
  } catch {
    return false;
  }
}

export function buildIdlSpecDemo({ specContext = {}, prompt = "" } = {}) {
  const mount = String(specContext?.mount || "").trim() || "navigator.customApi";
  const slugBase = String(specContext?.slug || "").trim() || slugifyPrompt(mount, "custom-idl");
  const id = slugifyPrompt(`${slugBase}-idl-demo`, "idl-demo");
  const title = String(specContext?.title || "").trim() || mount;
  const transport = String(specContext?.transport || "auto").trim() || "auto";
  const idl = String(specContext?.idl || "").trim();
  const notes = String(specContext?.notes || "").trim();
  const sampleTest = String(specContext?.sampleTest || "").trim();
  const customGoal = String(prompt || "").trim();
  const contract = parseWebIdlContract(idl, mount);
  const specHtml = buildCanonicalSpecHtml({ mount, transport, idl, notes });

  const isSignals = mount === "window.Signal" || (/\bSignal\.State\b/.test(idl) && /\bComputed\b/.test(idl));
  if (isSignals) {
    return {
      demo: {
        id,
        title: `${title} Interactive App`,
        description: `Live reactive counter built on ${mount} (Signal.State & Signal.Computed).`,
        apiStyle: "spec",
        specHtml,
        html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>${escapeHtmlText(title)}</h1>
        <p class="subtitle">Reactive graph running live on <code class="mono">${escapeHtmlText(mount)}</code> (${escapeHtmlText(transport)}).</p>
      </div>
      <span class="badge ok mono" id="sig-mount-badge">Checking...</span>
    </div>
  </section>

  <section class="card">
    <h2>Interactive Signal Counter</h2>
    <div class="stat-grid">
      <div class="stat"><div class="stat-label">count = new Signal.State()</div><div class="stat-val" id="sig-count">--</div></div>
      <div class="stat"><div class="stat-label">doubled = Signal.Computed()</div><div class="stat-val" id="sig-doubled">--</div></div>
      <div class="stat"><div class="stat-label">parity = Signal.Computed()</div><div class="stat-val" id="sig-parity">--</div></div>
    </div>
    <div class="row" style="margin-top: 12px;">
      <button type="button" id="sig-dec">-1</button>
      <button type="button" id="sig-inc">+1</button>
      <button type="button" id="sig-inc5">+5</button>
      <button type="button" class="secondary" id="sig-reset">Reset to 2</button>
    </div>
    <p class="status-line" id="sig-status" style="margin-top: 10px;">Initializing Signal graph...</p>
  </section>
</main>`,
        css: `${SHARED_APP_CSS_BASE}
.stat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
}
.stat {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-alt);
  padding: 10px 12px;
}
.stat-label { font-size: 0.74rem; color: var(--muted); font-family: ui-monospace, SFMono-Regular, monospace; }
.stat-val { font-size: 1.45rem; font-weight: 700; margin-top: 4px; font-variant-numeric: tabular-nums; }`,
        js: `const MOUNT = ${JSON.stringify(mount)};
const badgeEl = document.getElementById("sig-mount-badge");
const countEl = document.getElementById("sig-count");
const doubledEl = document.getElementById("sig-doubled");
const parityEl = document.getElementById("sig-parity");
const statusEl = document.getElementById("sig-status");

function resolveMount(pathStr) {
  const parts = String(pathStr || "").split(".");
  let cur = parts[0] === "navigator" ? navigator : parts[0] === "window" ? window : undefined;
  for (let i = 1; i < parts.length && cur != null; i += 1) cur = cur[parts[i]];
  return cur;
}

const sigApi = resolveMount(MOUNT);
if (!sigApi || typeof sigApi.State !== "function" || typeof sigApi.Computed !== "function") {
  badgeEl.textContent = "Not mounted";
  badgeEl.className = "badge err";
  statusEl.textContent = MOUNT + " is not mounted yet. Click Save & Synthesize first.";
} else {
  badgeEl.textContent = "Mounted live";
  badgeEl.className = "badge ok";
  const count = new sigApi.State(2);
  const doubled = new sigApi.Computed(() => count.get() * 2);
  const parity = new sigApi.Computed(() => (count.get() % 2 === 0 ? "even" : "odd"));

  function syncUi(reason) {
    const val = count.get();
    countEl.textContent = String(val);
    doubledEl.textContent = String(doubled.get());
    parityEl.textContent = String(parity.get());
    statusEl.textContent = reason + ": count=" + val + ", doubled=" + doubled.get() + ", parity=" + parity.get();
  }

  document.getElementById("sig-dec").addEventListener("click", () => { count.set(count.get() - 1); syncUi("Decremented"); });
  document.getElementById("sig-inc").addEventListener("click", () => { count.set(count.get() + 1); syncUi("Incremented"); });
  document.getElementById("sig-inc5").addEventListener("click", () => { count.set(count.get() + 5); syncUi("Added +5"); });
  document.getElementById("sig-reset").addEventListener("click", () => { count.set(2); syncUi("Reset"); });
  syncUi("Initialized reactive graph");
}`,
      },
      matchedTransports: transport && transport !== "auto" && transport !== "pure-js" ? [transport] : [],
    };
  }

  const paramHints = buildMethodParamHints(idl, contract.enums, contract.dictionaries);
  const methodsMeta = (contract.methods || []).filter((m) => !m.isStatic).map((m) => ({
    name: m.name,
    requiredArgs: m.requiredArgs || 0,
    returnsPromise: Boolean(m.returnsPromise),
    params: paramHints[m.name] || [],
  }));
  const attrNames = (contract.attributes || []).filter((a) => !a.isStatic).map((a) => a.name);
  const sampleValid = canCompileAsyncBody(sampleTest);
  const hasAttrs = attrNames.length > 0 && !contract.isConstructor;
  const hasMethods = methodsMeta.length > 0 && !contract.isConstructor;
  const hasSampleSection = Boolean(sampleValid || contract.isConstructor);

  const sampleFnLine = sampleValid
    ? `async function runSampleSnippet(logFn) {\n  const console = { log: (...a) => logFn(a), info: (...a) => logFn(a), warn: (...a) => logFn(a), error: (...a) => logFn(a) };\n${sampleTest}\n}`
    : `async function runSampleSnippet() {\n  return resolveTarget();\n}`;

  return {
    demo: {
      id,
      title: `${title} Interactive App`,
      description: customGoal
        ? `${customGoal.slice(0, 110)} (mounted on ${mount})`
        : `Auto-generated interactive app exercising ${mount} (${transport}).`,
      apiStyle: "spec",
      specHtml,
      html: `<main class="app">
  <header class="app-header">
    <div class="app-header-main">
      <h1>${escapeHtmlText(title)}</h1>
      <p class="subtitle">${escapeHtmlText(customGoal || notes || `Interactive WebIDL workspace for ${mount}.`)}</p>
      <div class="row meta-badges">
        <span class="badge mono">${escapeHtmlText(mount)}</span>
        <span class="badge" id="idl-api-badge">${escapeHtmlText(transport)}</span>
      </div>
    </div>
    ${hasSampleSection ? `<div class="row">
      <button type="button" class="secondary compact-btn" id="run-sample-btn">Run Sample</button>
    </div>` : ""}
  </header>

  ${hasSampleSection ? `<p class="status-line" id="sample-status" hidden></p>` : ""}

  ${hasAttrs ? `<section class="section-block">
    <div class="header">
      <h2>Attributes</h2>
      <button type="button" class="secondary compact-btn" id="refresh-attrs-btn">Refresh</button>
    </div>
    <div class="stat-grid" id="attr-grid"></div>
  </section>` : ""}

  ${hasMethods ? `<section class="section-block">
    <h2>Actions</h2>
    <div class="quick-actions" id="quick-actions" hidden></div>
    <div class="method-stack" id="method-controls"></div>
  </section>` : ""}

  <section class="section-block output-section">
    <div class="output-head">
      <div class="row">
        <h2>Live Output</h2>
        <span class="badge mono" id="last-method-badge" hidden></span>
        <span class="badge" id="run-state-badge">Idle</span>
      </div>
      <div class="row">
        <div class="seg-group" role="group" aria-label="Output view mode">
          <button type="button" class="seg-btn active" id="btn-out-formatted" aria-pressed="true">Formatted</button>
          <button type="button" class="seg-btn" id="btn-out-raw" aria-pressed="false">Raw JSON</button>
        </div>
        <button type="button" class="secondary compact-btn" id="copy-output-btn">Copy</button>
      </div>
    </div>
    <div id="api-output-formatted" class="formatted-output">
      <p class="empty-hint">Ready — click an action above to invoke <code class="mono">${escapeHtmlText(mount)}</code>.</p>
    </div>
    <pre class="mono output-box" id="api-output" hidden>Ready — click an action above to invoke ${escapeHtmlText(mount)}.</pre>
    ${contract.inheritsEventTarget ? `<div class="event-wrap">
      <h2>Events</h2>
      <pre class="mono output-box event-box" id="api-events">Listening for change/reading/update events...</pre>
    </div>` : ""}
  </section>
  <datalist id="discovered-ids"></datalist>
</main>`,
      css: `${SHARED_APP_CSS_BASE}
html, body { height: auto; overflow-x: hidden; }
body { padding: 14px 16px 24px; }
.app { max-width: 960px; gap: 14px; }
.app-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 12px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}
.app-header-main { display: flex; flex-direction: column; gap: 5px; min-width: 0; flex: 1 1 240px; }
.meta-badges { margin-top: 2px; }
.section-block { display: flex; flex-direction: column; gap: 8px; }
.compact-btn { min-height: 28px; padding: 3px 10px; font-size: 0.78rem; }
.stat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px;
}
.stat {
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
  padding: 8px 10px;
}
.stat-label { font-size: 0.72rem; color: var(--muted); font-family: ui-monospace, SFMono-Regular, monospace; }
.stat-val { font-size: 0.9rem; font-weight: 600; margin-top: 2px; word-break: break-word; font-variant-numeric: tabular-nums; }
.quick-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.quick-actions[hidden] { display: none; }
.method-stack { display: flex; flex-direction: column; gap: 10px; }
.method-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
}
.method-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.method-title { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.method-name { font-weight: 650; font-size: 0.9rem; color: var(--text); }
.method-sig { font-size: 0.74rem; color: var(--muted); }
.field-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 8px 10px;
  align-items: end;
}
.field-wrap { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.field-wrap.field-full { grid-column: 1 / -1; }
.field-label {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--muted);
}
.field-type { font-weight: 400; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.7rem; opacity: 0.8; }
.field-req { color: var(--err); }
.field-wrap input, .field-wrap select, .field-wrap textarea { width: 100%; min-width: 0; }
.field-wrap textarea { resize: vertical; min-height: 54px; line-height: 1.45; }
.field-check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 34px;
  font-size: 0.84rem;
  color: var(--text);
  cursor: pointer;
}
.field-check input { width: auto; min-height: auto; }
.seq-block { display: flex; flex-direction: column; gap: 6px; grid-column: 1 / -1; }
.seq-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.seq-list { display: flex; flex-direction: column; gap: 6px; }
.seq-item {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 6px;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-alt);
}
.seq-item-fields {
  flex: 1 1 200px;
  display: grid;
  grid-template-columns: minmax(105px, 140px) minmax(0, 1fr);
  gap: 6px;
  min-width: 0;
}
.seq-item-fields textarea { min-height: 38px; resize: vertical; }
.seq-item-fields .seq-wide { grid-column: 1 / -1; }
.seq-remove {
  min-height: 30px;
  padding: 2px 8px;
  font-size: 0.8rem;
  line-height: 1;
}
.adv-fields, .json-override {
  border-top: 1px solid var(--border);
  padding-top: 6px;
}
.adv-fields > summary, .json-override > summary {
  cursor: pointer;
  font-size: 0.76rem;
  font-weight: 600;
  color: var(--muted);
  user-select: none;
  padding: 2px 0;
}
.adv-fields > .field-grid { margin-top: 8px; }
.json-override > textarea {
  width: 100%;
  margin-top: 6px;
  resize: vertical;
  font-size: 0.78rem;
  background: var(--code-bg);
  color: var(--code-fg);
  border-color: var(--code-border);
}
.output-section { display: flex; flex-direction: column; gap: 8px; }
.output-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.seg-group {
  display: inline-flex;
  padding: 2px;
  gap: 2px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--panel-alt);
}
.seg-btn {
  min-height: 24px;
  padding: 2px 9px;
  font-size: 0.74rem;
  font-weight: 500;
  border: none;
  background: transparent;
  color: var(--muted);
  border-radius: 4px;
}
.seg-btn:hover:not(:disabled) { background: var(--panel); color: var(--text); }
.seg-btn.active { background: var(--panel); color: var(--text); font-weight: 600; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08); }
.formatted-output { display: flex; flex-direction: column; gap: 10px; }
.empty-hint {
  margin: 0;
  padding: 14px;
  border: 1px dashed var(--border-strong);
  border-radius: 8px;
  color: var(--muted);
  font-size: 0.84rem;
}
.res-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 10px;
}
.res-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 11px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  min-width: 0;
}
.res-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.res-card-title { font-weight: 650; font-size: 0.9rem; color: var(--text); overflow-wrap: anywhere; }
.res-card-id { font-size: 0.72rem; color: var(--muted); overflow-wrap: anywhere; }
.res-kv {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 3px 10px;
  font-size: 0.78rem;
}
.res-k { color: var(--muted); }
.res-v { color: var(--text); overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.res-chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px; }
.res-chip {
  font-size: 0.7rem;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--panel-alt);
  color: var(--muted);
}
.res-card-nested > summary { cursor: pointer; font-size: 0.74rem; color: var(--muted); }
.res-card-nested > pre {
  margin: 4px 0 0;
  padding: 8px;
  border-radius: 6px;
  background: var(--panel-alt);
  font-size: 0.72rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.res-card-actions { display: flex; gap: 6px; margin-top: auto; padding-top: 4px; }
.res-prose-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
}
.res-prose {
  margin: 0;
  font-family: inherit;
  font-size: 0.92rem;
  line-height: 1.55;
  color: var(--text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.kv-grid {
  display: grid;
  grid-template-columns: minmax(110px, max-content) minmax(0, 1fr);
  gap: 6px 14px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  font-size: 0.84rem;
}
.out-error {
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--err) 40%, var(--border));
  background: var(--err-soft);
  color: var(--err);
  font-size: 0.86rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.output-box {
  margin: 0;
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--code-bg);
  color: var(--code-fg);
  border: 1px solid var(--code-border);
  overflow-x: auto;
  overflow-y: visible;
  font-size: 0.8rem;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.output-box[hidden], .formatted-output[hidden] { display: none; }
.event-wrap { display: flex; flex-direction: column; gap: 6px; margin-top: 4px; }
.event-box { min-height: 72px; }`,
      js: `const MOUNT = ${JSON.stringify(mount)};
const ATTR_NAMES = ${JSON.stringify(attrNames)};
const METHODS = ${JSON.stringify(methodsMeta)};
const INHERITS_ET = ${Boolean(contract.inheritsEventTarget)};
const IS_CTOR = ${Boolean(contract.isConstructor)};

const apiBadge = document.getElementById("idl-api-badge");
const runBadge = document.getElementById("run-state-badge");
const lastMethodBadge = document.getElementById("last-method-badge");
const btnOutFormatted = document.getElementById("btn-out-formatted");
const btnOutRaw = document.getElementById("btn-out-raw");
const formattedEl = document.getElementById("api-output-formatted");
const outputEl = document.getElementById("api-output");
const attrGrid = document.getElementById("attr-grid");
const refreshAttrsBtn = document.getElementById("refresh-attrs-btn");
const quickActionsEl = document.getElementById("quick-actions");
const methodControlsEl = document.getElementById("method-controls");
const runSampleBtn = document.getElementById("run-sample-btn");
const sampleStatusEl = document.getElementById("sample-status");
const copyOutputBtn = document.getElementById("copy-output-btn");
const eventsEl = document.getElementById("api-events");
const discoveredIdsEl = document.getElementById("discovered-ids");

let outputMode = "formatted";
let lastRawText = "";
let primaryIdInputs = [];
let discoveredIds = new Set();

function makeEl(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

function resolveTarget() {
  const parts = String(MOUNT || "").split(".");
  let cur = parts[0] === "navigator" ? navigator : parts[0] === "window" ? window : undefined;
  for (let i = 1; i < parts.length && cur != null; i += 1) cur = cur[parts[i]];
  return cur;
}

function safeFormat(val) {
  if (typeof val === "string") return val;
  try {
    return JSON.stringify(val, (_k, v) => {
      if (typeof v === "function") return "[Function]";
      if (v instanceof Uint8Array) return Array.from(v);
      return v;
    }, 2);
  } catch {
    return String(val);
  }
}

function setOutputMode(mode) {
  outputMode = mode === "raw" ? "raw" : "formatted";
  const isFmt = outputMode === "formatted";
  if (btnOutFormatted) {
    btnOutFormatted.classList.toggle("active", isFmt);
    btnOutFormatted.setAttribute("aria-pressed", String(isFmt));
  }
  if (btnOutRaw) {
    btnOutRaw.classList.toggle("active", !isFmt);
    btnOutRaw.setAttribute("aria-pressed", String(!isFmt));
  }
  if (formattedEl) formattedEl.hidden = !isFmt;
  if (outputEl) outputEl.hidden = isFmt;
}

if (btnOutFormatted) btnOutFormatted.addEventListener("click", () => setOutputMode("formatted"));
if (btnOutRaw) btnOutRaw.addEventListener("click", () => setOutputMode("raw"));

function recordDiscoveredIds(data) {
  if (!Array.isArray(data) || !discoveredIdsEl) return;
  let added = false;
  for (const item of data) {
    if (item && typeof item === "object" && typeof item.id === "string" && item.id.trim()) {
      const id = item.id.trim();
      if (!discoveredIds.has(id)) {
        discoveredIds.add(id);
        added = true;
      }
    }
  }
  if (!added) return;
  const opts = [...discoveredIds].slice(0, 64).map((id) => {
    const o = document.createElement("option");
    o.value = id;
    return o;
  });
  discoveredIdsEl.replaceChildren(...opts);
}

function fillPrimaryId(idVal) {
  if (!idVal) return;
  let first = null;
  for (const entry of primaryIdInputs) {
    entry.input.value = idVal;
    entry.sync();
    if (!first) first = entry.card;
  }
  if (first && typeof first.scrollIntoView === "function") {
    first.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function statusBadgeClass(val) {
  const s = String(val || "").toLowerCase();
  if (["ready", "available", "active", "ok", "true", "online", "connected", "stop"].includes(s)) return "badge ok";
  if (["rate-limited", "warning", "warn", "busy", "auth-required", "pending"].includes(s)) return "badge warn";
  if (["error", "failed", "unavailable", "offline", "false"].includes(s)) return "badge err";
  return "badge";
}

function extractChatText(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  if (typeof obj.content === "string") return obj.content;
  if (typeof obj.text === "string") return obj.text;
  if (typeof obj.output === "string") return obj.output;
  if (obj.message && typeof obj.message.content === "string") return obj.message.content;
  if (Array.isArray(obj.choices) && obj.choices[0]?.message && typeof obj.choices[0].message.content === "string") {
    return obj.choices[0].message.content;
  }
  return null;
}

function renderFormattedOutput(res, err, methodName) {
  if (lastMethodBadge && methodName) {
    lastMethodBadge.hidden = false;
    lastMethodBadge.textContent = methodName + "()";
  }
  if (!formattedEl) return;
  if (err) {
    const msg = (err?.code || err?.name || "Error") + ": " + (err?.message || err);
    formattedEl.replaceChildren(makeEl("div", "out-error", msg));
    return;
  }
  if (res === undefined) {
    formattedEl.replaceChildren(makeEl("p", "empty-hint", "Completed cleanly (undefined)."));
    return;
  }
  if (res === null || typeof res !== "object") {
    formattedEl.replaceChildren(makeEl("div", "res-prose-card", String(res)));
    return;
  }
  if (Array.isArray(res)) {
    recordDiscoveredIds(res);
    if (res.length === 0) {
      formattedEl.replaceChildren(makeEl("p", "empty-hint", "Returned an empty list []."));
      return;
    }
    if (res.every((it) => it && typeof it === "object" && !Array.isArray(it))) {
      const grid = makeEl("div", "res-grid");
      for (const item of res) {
        const card = makeEl("article", "res-card");
        const head = makeEl("div", "res-card-head");
        const titleWrap = makeEl("div");
        const titleStr = item.name || item.label || item.title || item.id || "Item";
        titleWrap.append(makeEl("div", "res-card-title", titleStr));
        if (item.id && item.id !== titleStr) {
          titleWrap.append(makeEl("div", "res-card-id mono", item.id));
        }
        head.append(titleWrap);
        const statusVal = item.status !== undefined ? item.status : (typeof item.ready === "boolean" ? (item.ready ? "ready" : "unavailable") : (typeof item.available === "boolean" ? (item.available ? "available" : "unavailable") : null));
        if (statusVal !== null) {
          head.append(makeEl("span", statusBadgeClass(statusVal), String(statusVal)));
        }
        card.append(head);

        const skipKeys = new Set(["id", "name", "label", "title", "status", "ready", "available"]);
        const kv = makeEl("div", "res-kv");
        let kvCount = 0;
        const nestedEntries = [];
        for (const [k, v] of Object.entries(item)) {
          if (skipKeys.has(k) || v === undefined || v === null || v === "") continue;
          if (Array.isArray(v) || typeof v === "object") {
            nestedEntries.push([k, v]);
          } else {
            kv.append(makeEl("span", "res-k", k), makeEl("span", "res-v", String(v)));
            kvCount += 1;
          }
        }
        if (kvCount > 0) card.append(kv);

        for (const [nk, nv] of nestedEntries) {
          if (Array.isArray(nv) && nv.length > 0 && nv.every((x) => typeof x !== "object" || x === null)) {
            const chipRow = makeEl("div", "res-chips");
            for (const x of nv.slice(0, 8)) chipRow.append(makeEl("span", "res-chip", String(x)));
            if (nv.length > 8) chipRow.append(makeEl("span", "res-chip", "+" + (nv.length - 8)));
            card.append(chipRow);
          } else if (Array.isArray(nv) && nv.length === 0) {
            continue;
          } else {
            const det = makeEl("details", "res-card-nested");
            det.append(makeEl("summary", "", nk + (Array.isArray(nv) ? " (" + nv.length + ")" : "")));
            det.append(makeEl("pre", "mono", safeFormat(nv)));
            card.append(det);
          }
        }

        if (typeof item.id === "string" && item.id.trim() && primaryIdInputs.length > 0) {
          const actions = makeEl("div", "res-card-actions");
          const useBtn = makeEl("button", "secondary compact-btn", "Use");
          useBtn.type = "button";
          useBtn.addEventListener("click", () => fillPrimaryId(item.id.trim()));
          actions.append(useBtn);
          card.append(actions);
        }
        grid.append(card);
      }
      formattedEl.replaceChildren(grid);
      return;
    }
    const chipRow = makeEl("div", "res-chips");
    for (const x of res) chipRow.append(makeEl("span", "res-chip mono", safeFormat(x)));
    formattedEl.replaceChildren(chipRow);
    return;
  }

  const chatText = extractChatText(res);
  if (chatText !== null) {
    const card = makeEl("div", "res-prose-card");
    const pills = makeEl("div", "row");
    for (const k of ["providerId", "provider", "model", "finishReason", "accountId"]) {
      if (res[k] !== undefined && res[k] !== null && res[k] !== "") {
        pills.append(makeEl("span", k === "finishReason" ? statusBadgeClass(res[k]) : "badge mono", k + ": " + res[k]));
      }
    }
    if (typeof res.latencyMs === "number") {
      pills.append(makeEl("span", "badge", res.latencyMs + "ms"));
    }
    if (res.usage && typeof res.usage.totalTokens === "number") {
      pills.append(makeEl("span", "badge", res.usage.totalTokens + " tok"));
    }
    if (pills.childNodes.length > 0) card.append(pills);
    card.append(makeEl("div", "res-prose", chatText || "(empty response)"));
    formattedEl.replaceChildren(card);
    return;
  }

  const kv = makeEl("div", "kv-grid");
  const entries = Object.entries(res);
  if (entries.length === 0) {
    formattedEl.replaceChildren(makeEl("p", "empty-hint", "Returned an empty object {}."));
    return;
  }
  for (const [k, v] of entries) {
    kv.append(makeEl("span", "res-k mono", k));
    if (v && typeof v === "object") {
      kv.append(makeEl("pre", "output-box mono", safeFormat(v)));
    } else {
      kv.append(makeEl("span", "res-v", String(v)));
    }
  }
  formattedEl.replaceChildren(kv);
}

function showResult(res, err, methodName, args) {
  if (err) {
    lastRawText = (err?.code || err?.name || "Error") + ": " + (err?.message || err);
  } else {
    const header = methodName ? "// " + MOUNT + "." + methodName + "(" + (args || []).map((a) => JSON.stringify(a)).join(", ") + ")\\n" : "";
    lastRawText = header + (res === undefined ? "(completed — undefined)" : safeFormat(res));
  }
  if (outputEl) outputEl.textContent = lastRawText;
  renderFormattedOutput(res, err, methodName);
}

${sampleFnLine}

function refreshAttributes() {
  const target = resolveTarget();
  if (!attrGrid) return;
  if (!target) {
    attrGrid.replaceChildren();
    return;
  }
  const cards = ATTR_NAMES.map((name) => {
    const box = makeEl("div", "stat");
    box.append(makeEl("div", "stat-label", name));
    let valText = "";
    try {
      const v = target[name];
      valText = v === undefined ? "undefined" : v === null ? "null" : typeof v === "object" ? safeFormat(v) : String(v);
    } catch (err) {
      valText = "Error: " + (err?.message || err);
    }
    box.append(makeEl("div", "stat-val", valText));
    return box;
  });
  attrGrid.replaceChildren(...cards);
}

function isIdField(name) {
  return /^(providerid|accountid|provider|deviceid)$/i.test(String(name || ""));
}

function isLongTextField(name, type) {
  if (!/string/i.test(String(type || "DOMString"))) return false;
  return /prompt|content|text|body|message/i.test(String(name || ""));
}

function isPrimaryDictField(f, idx) {
  if (f.required) return true;
  if (/^(providerid|accountid|provider|model|prompt|messages|text|query|hostname|message|pattern|value)$/i.test(f.name)) return true;
  return idx < 4 && !f.optional;
}

function defaultTextForField(f) {
  const lower = String(f.name || "").toLowerCase();
  if (lower === "prompt" || (lower.includes("message") && !lower.includes("messages"))) return "Say hello in one sentence";
  if (lower === "content") return "Hello!";
  if (lower === "providerid" || lower === "provider") return "agy";
  if (lower.includes("host")) return "example.com";
  if (lower.includes("text") || lower.includes("query")) return "Hello Spec Runtime";
  return f.defaultRaw || "";
}

function createPrimitiveControl(f, onChange, onRunShortcut, cardRef) {
  if (Array.isArray(f.enumValues) && f.enumValues.length > 0) {
    const sel = document.createElement("select");
    for (const ev of f.enumValues) {
      const opt = document.createElement("option");
      opt.value = ev;
      opt.textContent = ev;
      if ((f.defaultRaw && f.defaultRaw === ev) || (!f.defaultRaw && ev === "user")) opt.selected = true;
      sel.append(opt);
    }
    sel.addEventListener("change", onChange);
    return { node: sel, getValue: () => sel.value, inputEl: sel };
  }
  if (/boolean/i.test(String(f.type || ""))) {
    const lbl = makeEl("label", "field-check");
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = f.defaultRaw === "true";
    chk.addEventListener("change", onChange);
    lbl.append(chk, makeEl("span", "", f.name));
    return { node: lbl, getValue: () => chk.checked, inputEl: chk, skipLabel: true };
  }
  if (/short|long|double|float|number/i.test(String(f.type || ""))) {
    const inp = document.createElement("input");
    inp.type = "number";
    inp.step = "any";
    if (f.defaultRaw) inp.value = f.defaultRaw;
    inp.placeholder = f.optional ? "optional" : "0";
    inp.addEventListener("input", onChange);
    inp.addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); onRunShortcut(); } });
    return {
      node: inp,
      getValue: () => {
        const s = inp.value.trim();
        if (!s) return undefined;
        const n = Number(s);
        return Number.isFinite(n) ? n : undefined;
      },
      inputEl: inp,
    };
  }
  if (f.seqItemType && !f.seqItemDictFields) {
    const inp = document.createElement("input");
    inp.type = "text";
    inp.placeholder = "comma-separated " + f.seqItemType;
    inp.addEventListener("input", onChange);
    return {
      node: inp,
      getValue: () => {
        const s = inp.value.trim();
        if (!s) return undefined;
        return s.split(",").map((x) => x.trim()).filter(Boolean);
      },
      inputEl: inp,
    };
  }
  if (isLongTextField(f.name, f.type)) {
    const ta = document.createElement("textarea");
    ta.rows = 2;
    ta.value = defaultTextForField(f);
    ta.placeholder = f.name;
    ta.addEventListener("input", onChange);
    ta.addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); onRunShortcut(); } });
    return { node: ta, getValue: () => { const s = ta.value; return s === "" && f.optional ? undefined : s; }, inputEl: ta, fullWidth: true };
  }
  const inp = document.createElement("input");
  inp.type = "text";
  inp.value = defaultTextForField(f);
  inp.placeholder = f.optional ? f.name + " (optional)" : f.name;
  if (isIdField(f.name)) {
    inp.setAttribute("list", "discovered-ids");
    if (cardRef) primaryIdInputs.push({ input: inp, sync: onChange, card: cardRef });
  }
  inp.addEventListener("input", onChange);
  inp.addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); onRunShortcut(); } });
  return {
    node: inp,
    getValue: () => {
      const s = inp.value.trim();
      if (!s) return f.optional ? undefined : "";
      if (/object|record|any/i.test(String(f.type || ""))) {
        try { return JSON.parse(s); } catch { return s; }
      }
      return s;
    },
    inputEl: inp,
  };
}

function createSequenceDictBuilder(f, onChange, onRunShortcut) {
  const wrap = makeEl("div", "seq-block");
  const head = makeEl("div", "seq-head");
  const lbl = makeEl("span", "field-label", f.name);
  lbl.append(makeEl("span", "field-type", "sequence<" + f.seqItemType + ">"));
  const addBtn = makeEl("button", "secondary compact-btn", "+ Add");
  addBtn.type = "button";
  head.append(lbl, addBtn);
  const listEl = makeEl("div", "seq-list");
  const items = [];

  function addRow() {
    const row = makeEl("div", "seq-item");
    const fieldsBox = makeEl("div", "seq-item-fields");
    const getters = [];
    for (const sf of f.seqItemDictFields || []) {
      const ctrl = createPrimitiveControl(sf, onChange, onRunShortcut, null);
      if (ctrl.fullWidth && (f.seqItemDictFields || []).length > 2) ctrl.node.classList.add("seq-wide");
      fieldsBox.append(ctrl.node);
      getters.push({ name: sf.name, getValue: ctrl.getValue });
    }
    const rmBtn = makeEl("button", "secondary seq-remove", "×");
    rmBtn.type = "button";
    rmBtn.setAttribute("aria-label", "Remove item");
    const entry = { row, getters };
    rmBtn.addEventListener("click", () => {
      const idx = items.indexOf(entry);
      if (idx >= 0) items.splice(idx, 1);
      row.remove();
      onChange();
    });
    items.push(entry);
    row.append(fieldsBox, rmBtn);
    listEl.append(row);
    onChange();
  }

  addBtn.addEventListener("click", addRow);
  wrap.append(head, listEl);
  addRow();

  return {
    node: wrap,
    getValue: () =>
      items
        .map((it) => {
          const obj = {};
          for (const g of it.getters) {
            const v = g.getValue();
            if (v !== undefined) obj[g.name] = v;
          }
          return obj;
        })
        .filter((o) => Object.keys(o).length > 0),
  };
}

function buildMethodRunner(m, btn) {
  return async (getArgsFn) => {
    const target = resolveTarget();
    if (!target || typeof target[m.name] !== "function") {
      runBadge.textContent = "Not mounted";
      runBadge.className = "badge err";
      showResult(null, new Error(MOUNT + "." + m.name + " is not available yet."), m.name, []);
      return;
    }
    const args = getArgsFn();
    const t0 = performance.now();
    btn.disabled = true;
    runBadge.textContent = "Running...";
    runBadge.className = "badge warn";
    try {
      const res = await target[m.name](...args);
      const ms = Math.round(performance.now() - t0);
      runBadge.textContent = "OK (" + ms + "ms)";
      runBadge.className = "badge ok";
      showResult(res, null, m.name, args);
      refreshAttributes();
    } catch (err) {
      const ms = Math.round(performance.now() - t0);
      runBadge.textContent = (err?.code || err?.name || "Error") + " (" + ms + "ms)";
      runBadge.className = "badge err";
      showResult(null, err, m.name, args);
    } finally {
      btn.disabled = false;
    }
  };
}

function renderMethods() {
  if (!methodControlsEl) return;
  primaryIdInputs = [];
  const quickBtns = [];
  const cards = [];

  for (const m of METHODS) {
    if (!m.params || m.params.length === 0) {
      const btn = makeEl("button", quickBtns.length === 0 ? "" : "secondary", m.name + "()");
      btn.type = "button";
      const run = buildMethodRunner(m, btn);
      btn.addEventListener("click", () => run(() => []));
      quickBtns.push(btn);
      continue;
    }

    const card = makeEl("div", "method-card");
    const head = makeEl("div", "method-head");
    const titleBox = makeEl("div", "method-title");
    titleBox.append(makeEl("span", "method-name mono", m.name + "()"));
    const sigStr = m.params.map((p) => (p.optional ? p.name + "?" : p.name) + ": " + p.type).join(", ");
    titleBox.append(makeEl("span", "method-sig mono", "(" + sigStr + ")"));
    const btn = makeEl("button", "", "Call " + m.name + "()");
    btn.type = "button";
    head.append(titleBox, btn);
    card.append(head);

    let jsonDirty = false;
    const jsonTa = document.createElement("textarea");
    jsonTa.className = "mono json-input";
    jsonTa.rows = 5;
    jsonTa.setAttribute("aria-label", m.name + " JSON payload");
    const paramReaders = [];

    const readStructuredArgs = () =>
      paramReaders.map((pr) => pr()).filter((v) => v !== undefined);

    const syncJson = () => {
      if (jsonDirty) return;
      const args = readStructuredArgs();
      jsonTa.value = JSON.stringify(args.length === 1 ? args[0] : args, null, 2);
    };

    const run = buildMethodRunner(m, btn);
    const trigger = () =>
      run(() => {
        if (jsonDirty) {
          const parsed = JSON.parse(jsonTa.value.trim() || "[]");
          return m.params.length === 1 ? [parsed] : (Array.isArray(parsed) ? parsed : [parsed]);
        }
        return readStructuredArgs();
      });

    for (const p of m.params) {
      if (Array.isArray(p.dictFields) && p.dictFields.length > 0) {
        const primaryGrid = makeEl("div", "field-grid");
        const advGrid = makeEl("div", "field-grid");
        let advCount = 0;
        const fieldGetters = [];

        p.dictFields.forEach((f, idx) => {
          const isPrimary = isPrimaryDictField(f, idx);
          const targetGrid = isPrimary ? primaryGrid : advGrid;
          if (!isPrimary) advCount += 1;

          if (f.seqItemDictFields && f.seqItemDictFields.length > 0) {
            const seqCtrl = createSequenceDictBuilder(f, syncJson, trigger);
            targetGrid.append(seqCtrl.node);
            fieldGetters.push({ name: f.name, getValue: seqCtrl.getValue });
            return;
          }

          const ctrl = createPrimitiveControl(f, syncJson, trigger, card);
          if (ctrl.skipLabel) {
            targetGrid.append(ctrl.node);
          } else {
            const wrap = makeEl("div", ctrl.fullWidth ? "field-wrap field-full" : "field-wrap");
            const lbl = makeEl("label", "field-label", f.name);
            if (f.required) lbl.append(makeEl("span", "field-req", "*"));
            lbl.append(makeEl("span", "field-type", f.type));
            wrap.append(lbl, ctrl.node);
            targetGrid.append(wrap);
          }
          fieldGetters.push({ name: f.name, getValue: ctrl.getValue });
        });

        card.append(primaryGrid);
        if (advCount > 0) {
          const det = makeEl("details", "adv-fields");
          det.append(makeEl("summary", "", "Optional fields (" + advCount + ")"), advGrid);
          card.append(det);
        }

        paramReaders.push(() => {
          const obj = {};
          for (const fg of fieldGetters) {
            const v = fg.getValue();
            if (v !== undefined) obj[fg.name] = v;
          }
          return obj;
        });
      } else if (p.seqItemDictFields && p.seqItemDictFields.length > 0) {
        const seqCtrl = createSequenceDictBuilder(p, syncJson, trigger);
        card.append(seqCtrl.node);
        paramReaders.push(seqCtrl.getValue);
      } else {
        const grid = makeEl("div", "field-grid");
        const ctrl = createPrimitiveControl(p, syncJson, trigger, card);
        if (ctrl.skipLabel) {
          grid.append(ctrl.node);
        } else {
          const wrap = makeEl("div", ctrl.fullWidth ? "field-wrap field-full" : "field-wrap");
          const lbl = makeEl("label", "field-label", p.name);
          if (!p.optional) lbl.append(makeEl("span", "field-req", "*"));
          lbl.append(makeEl("span", "field-type", p.type));
          wrap.append(lbl, ctrl.node);
          grid.append(wrap);
        }
        card.append(grid);
        paramReaders.push(ctrl.getValue);
      }
    }

    const jsonDet = makeEl("details", "json-override");
    jsonDet.append(makeEl("summary", "", "JSON Payload"), jsonTa);
    jsonTa.addEventListener("input", () => { jsonDirty = true; });
    card.append(jsonDet);

    btn.addEventListener("click", trigger);
    syncJson();
    cards.push(card);
  }

  if (quickActionsEl) {
    quickActionsEl.hidden = quickBtns.length === 0;
    quickActionsEl.replaceChildren(...quickBtns);
  }
  methodControlsEl.replaceChildren(...cards);
}

async function triggerSampleRun() {
  const target = resolveTarget();
  if (!target) {
    apiBadge.textContent = "Not mounted";
    apiBadge.className = "badge err";
    if (sampleStatusEl) sampleStatusEl.textContent = MOUNT + " is not mounted yet. Synthesize & Mount above first.";
    return;
  }
  const logLines = [];
  const t0 = performance.now();
  runBadge.textContent = "Running sample...";
  runBadge.className = "badge warn";
  try {
    const out = await runSampleSnippet((args) => logLines.push(args.map(safeFormat).join(" ")));
    const ms = Math.round(performance.now() - t0);
    runBadge.textContent = "OK (" + ms + "ms)";
    runBadge.className = "badge ok";
    const displayRes = out !== undefined ? out : (logLines.length ? logLines.join("\\n") : undefined);
    showResult(displayRes, null, "sample", []);
    if (sampleStatusEl) {
      sampleStatusEl.hidden = false;
      sampleStatusEl.textContent = "Sample executed cleanly in " + ms + "ms.";
    }
    refreshAttributes();
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    runBadge.textContent = (err?.code || err?.name || "Error") + " (" + ms + "ms)";
    runBadge.className = "badge err";
    showResult(null, err, "sample", []);
    if (sampleStatusEl) {
      sampleStatusEl.hidden = false;
      sampleStatusEl.textContent = "Note: " + (err?.message || err);
    }
  }
}

function initDemo() {
  const target = resolveTarget();
  if (target) {
    apiBadge.textContent = IS_CTOR ? "Constructor mounted" : "Mounted live";
    apiBadge.className = "badge ok";
    if (INHERITS_ET && typeof target.addEventListener === "function" && eventsEl) {
      const eventLines = [];
      for (const evtType of ["change", "reading", "update", "tick", "statechange", "error"]) {
        target.addEventListener(evtType, (ev) => {
          const ts = new Date().toISOString().slice(11, 23);
          const detail = ev?.detail !== undefined ? " " + safeFormat(ev.detail) : "";
          eventLines.unshift("[" + ts + "] " + evtType + detail);
          if (eventLines.length > 8) eventLines.length = 8;
          eventsEl.textContent = eventLines.join("\\n");
          refreshAttributes();
        });
      }
    }
  } else {
    apiBadge.textContent = "Not mounted";
    apiBadge.className = "badge warn";
  }

  refreshAttributes();
  renderMethods();
  if (refreshAttrsBtn) refreshAttrsBtn.addEventListener("click", refreshAttributes);
  if (runSampleBtn) runSampleBtn.addEventListener("click", triggerSampleRun);
  if (copyOutputBtn) {
    copyOutputBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(lastRawText || outputEl?.textContent || "");
        const prev = copyOutputBtn.textContent;
        copyOutputBtn.textContent = "Copied";
        setTimeout(() => { copyOutputBtn.textContent = prev; }, 1200);
      } catch {}
    });
  }

  if (target) {
    if (sampleStatusEl && ${Boolean(sampleValid)}) {
      triggerSampleRun();
    } else if (!IS_CTOR) {
      const safeInit = METHODS.find((m) => /^(get|read|list|check|inspect|status|snapshot)/i.test(m.name) && (m.requiredArgs || 0) === 0);
      if (safeInit) {
        Promise.resolve().then(async () => {
          try {
            const res = await target[safeInit.name]();
            runBadge.textContent = "Ready";
            runBadge.className = "badge ok";
            showResult(res, null, safeInit.name, []);
            refreshAttributes();
          } catch {}
        });
      }
    }
  }
}

initDemo();`,
    },
    matchedTransports: transport && transport !== "auto" && transport !== "pure-js" ? [transport] : [],
  };
}

function buildIdeDemoSystemPrompt({ apiStyle, schemas, specContext = null }) {
  const schemaBlocks =
    schemas.length > 0
      ? schemas
          .map(
            (t) =>
              `[${t.name} v${t.schemaVersion}] ${t.description || "(no description)"}\n${t.schemaText || "(no schema text)"}`,
          )
          .join("\n\n")
      : "(no host transports mounted — pure browser JavaScript only)";

  const styleRules =
    apiStyle === "spec"
      ? [
          'Selected API style: "spec".',
          '- Provide a valid <script type="text/spec" data-mount="navigator.<name>" data-transport="<transport>" data-format="webidl">...</script> block in "specHtml".',
          specContext?.mount
            ? `- IMPORTANT: Invoke the already-mounted WebIDL API at '${specContext.mount}' (transport '${specContext.transport || "auto"}') directly in "js". Include interactive buttons/inputs tailored to its WebIDL methods and attributes.`
            : '- Call the declared navigator.<name> capability from "js".',
        ]
      : [
          'Selected API style: "proxy".',
          '- Leave "specHtml" as an empty string "".',
          "- Invoke capabilities via the dynamic window.api.<namespace>.<method>(...) proxy (or window.network.dns.lookup(...) for DNS queries).",
        ];

  const specSection = specContext
    ? [
        "",
        "Target WebIDL Contract from IDL Studio:",
        `- Mount: ${specContext.mount || "navigator.customApi"}`,
        `- Transport: ${specContext.transport || "auto"}`,
        `- WebIDL:\n${String(specContext.idl || "").trim()}`,
        specContext.notes ? `- Notes: ${specContext.notes}` : "",
        specContext.sampleTest ? `- Sample Usage:\n${specContext.sampleTest}` : "",
      ].filter(Boolean)
    : [];

  return [
    "You generate a self-contained split-pane web mini-app demo for the Spec Runtime IDE.",
    "Strict Rules:",
    "1. Return ONLY a single valid JSON object with keys: id, title, description, apiStyle, specHtml, html, css, js. No markdown fences or extra prose.",
    '2. "id" must be a lowercase kebab-case slug matching /^[a-z0-9][a-z0-9-]{0,63}$/.',
    '3. "html", "css", "js", and "specHtml" must each be <= 65536 UTF-8 bytes.',
    "4. ZERO-innerHTML RULE: In js, NEVER use innerHTML, outerHTML, or insertAdjacentHTML. Build and update DOM exclusively with document.createElement, textContent, replaceChildren, appendChild, classList, dataset, and setAttribute.",
    "5. Use plain, direct technical copy in UI labels and descriptions.",
    "6. Wrap async capability calls in try/catch and display observable status and errors in the DOM.",
    ...styleRules,
    ...specSection,
    "",
    "Live Available Host Transports (including dynamically mounted host-* transports):",
    schemaBlocks,
  ].join("\n");
}

function parseJsonObjectFromModel(raw) {
  let cleaned = stripCodeFences(raw);
  const jsonFence = /^```(?:json)?\s*\n([\s\S]*?)\n```\s*$/i.exec(cleaned);
  if (jsonFence) cleaned = jsonFence[1].trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw makeCodedError(SyntaxError, "InvalidLlmJson", "Model response was not valid JSON");
  }
}

export async function generateIdeDemo({
  prompt = "",
  apiStyle = "proxy",
  specContext = null,
  router = null,
  llmOptions = {},
  env = process.env,
  onTextDelta = null,
  onReasoningDelta = null,
} = {}) {
  const hasSpecContext = Boolean(specContext && typeof specContext === "object" && (specContext.idl || specContext.mount));
  if (!hasSpecContext && (typeof prompt !== "string" || !prompt.trim())) {
    throw makeCodedError(TypeError, "InvalidPrompt", "generateIdeDemo requires a non-empty prompt string");
  }
  const effectiveApiStyle = hasSpecContext ? "spec" : apiStyle;
  const cleanPrompt =
    typeof prompt === "string" && prompt.trim()
      ? prompt.trim()
      : `Build an interactive demo web app exercising ${specContext.title || specContext.mount || "this WebIDL API"}.`;
  if (cleanPrompt.length > MAX_PROMPT_CHARS) {
    throw makeCodedError(
      RangeError,
      "PromptTooLong",
      `Prompt (${cleanPrompt.length} chars) exceeds ${MAX_PROMPT_CHARS} character limit`,
    );
  }
  if (!IDE_DEMO_API_STYLES.includes(effectiveApiStyle)) {
    throw makeCodedError(
      TypeError,
      "InvalidApiStyle",
      `apiStyle must be one of [${IDE_DEMO_API_STYLES.join(", ")}]`,
    );
  }

  const start = Date.now();
  const schemas = getLiveTransportSchemas(router);
  const availableTransports = schemas.map((s) => s.name);
  const hostTransports = availableTransports.filter((name) => name.startsWith("host-"));
  const providerInfo = resolveProvider(env, llmOptions);

  if (providerInfo.provider === "mock") {
    const generated = hasSpecContext
      ? buildIdlSpecDemo({ specContext, prompt: cleanPrompt })
      : generateMockIdeDemo({ prompt: cleanPrompt, apiStyle: effectiveApiStyle, schemas });
    const validated = validateIdeDemoInput({
      ...generated.demo,
      apiStyle: effectiveApiStyle,
    });
    return {
      demo: validated,
      provider: providerInfo.provider,
      model: providerInfo.model,
      googleApi: providerInfo.googleApi || null,
      attempts: 1,
      durationMs: Date.now() - start,
      availableTransports,
      hostTransports,
      matchedTransports: generated.matchedTransports,
    };
  }

  const model = createModelInstance(providerInfo, env);
  const instructions = buildIdeDemoSystemPrompt({
    apiStyle: effectiveApiStyle,
    schemas,
    specContext: hasSpecContext ? specContext : null,
  });
  const messages = [
    {
      role: "user",
      content: hasSpecContext
        ? `Build an interactive "${effectiveApiStyle}"-mode demo mini-app for the WebIDL API mounted at '${specContext.mount || "navigator.customApi"}':\n\n${cleanPrompt}`
        : `Build a "${effectiveApiStyle}"-mode Spec Runtime IDE mini-app for this request:\n\n${cleanPrompt}`,
    },
  ];

  const maxAttempts = 3;
  let lastError = null;
  const fallbackSpecHtml = hasSpecContext ? buildCanonicalSpecHtml(specContext) : "";

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const reasoning = resolveSynthesisReasoning(providerInfo, { attempt, task: "synthesize", env, llmOptions });
    const raw = await streamModelText({
      model,
      instructions,
      messages,
      reasoning,
      onReasoningDelta: onReasoningDelta || llmOptions.onReasoningDelta,
      onTextDelta: onTextDelta || llmOptions.onTextDelta,
    });

    try {
      const parsed = parseJsonObjectFromModel(raw);
      const validated = validateIdeDemoInput({
        ...parsed,
        apiStyle: hasSpecContext ? "spec" : (parsed?.apiStyle || effectiveApiStyle),
        specHtml: parsed?.specHtml || fallbackSpecHtml,
      });
      const matchedTransports = availableTransports.filter(
        (name) => validated.js.includes(name) || validated.specHtml.includes(name),
      );
      return {
        demo: validated,
        provider: providerInfo.provider,
        model: providerInfo.model,
        googleApi: providerInfo.googleApi || null,
        attempts: attempt,
        durationMs: Date.now() - start,
        availableTransports,
        hostTransports,
        matchedTransports,
      };
    } catch (err) {
      lastError = err;
      messages.push(
        { role: "assistant", content: raw },
        {
          role: "user",
          content: `Validation failed: ${err.message}. Fix the issue (ensure valid JSON, valid slug id, and ZERO forbidden DOM sinks) and return ONLY the JSON object.`,
        },
      );
    }
  }

  throw makeCodedError(
    Error,
    "IdeDemoGenerationFailed",
    `LLM IDE demo generation (${providerInfo.provider}/${providerInfo.model}) failed after ${maxAttempts} attempts: ${lastError?.message || "unknown error"}`,
  );
}
