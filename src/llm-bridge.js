import { streamText } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenAI } from "@ai-sdk/openai";
import { verifySynthesizedShim } from "./verifier.js";
import { synthesizeMock, synthesizePureSoftwareMock } from "./mocks/llm-shim-mocks.js";

export { synthesizeMock, synthesizePureSoftwareMock };

const DEFAULT_LLM_TIMEOUT_MS = 90_000;
const MINIMAL_REASONING_MODELS_RE = /^gemini-(?:helium|3\.5-flash|3\.6-flash|3\.5-flash-lite|nano-banana)/i;
const GOOGLE_LEVEL_REASONING_RE = /^gemini-(?:helium|4-|3\.[5-9]|3-)/i;
const VALID_REASONING_LEVELS = new Set(["none", "minimal", "low", "medium", "high", "xhigh"]);
const providerReasoningMap = new WeakMap();
const modelReasoningMap = new WeakMap();

export function resolveSynthesisReasoning(providerInfo, { attempt = 1, task = "synthesize", env = process.env, llmOptions = {} } = {}) {
  const attached = providerInfo && typeof providerInfo === "object" ? providerReasoningMap.get(providerInfo) : null;
  const override = String(
    llmOptions?.reasoning || attached?.reasoning || env?.SPEC_LLM_REASONING || "",
  )
    .trim()
    .toLowerCase();
  if (override && override !== "auto") {
    return VALID_REASONING_LEVELS.has(override) ? override : undefined;
  }

  const provider = String(providerInfo?.provider || "").toLowerCase();
  const modelId = String(providerInfo?.model || "");
  if (provider === "google" && GOOGLE_LEVEL_REASONING_RE.test(modelId)) {
    const supportsMinimal = MINIMAL_REASONING_MODELS_RE.test(modelId);
    if (task === "plan") return supportsMinimal ? "minimal" : "low";
    if (attempt > 1) return "medium";
    return supportsMinimal ? "minimal" : "low";
  }
  if (provider === "openai" && /^(?:gpt-[56]|o[34])/i.test(modelId)) {
    if (task === "plan") return "low";
    return attempt > 1 ? "medium" : "low";
  }
  return undefined;
}

export function inferDefaultReasoningForModel(model, env = process.env) {
  const meta = model && typeof model === "object" ? modelReasoningMap.get(model) : null;
  if (meta?.providerInfo) {
    return resolveSynthesisReasoning(meta.providerInfo, {
      attempt: 1,
      task: "synthesize",
      env: meta.env || env,
      llmOptions: meta.reasoning ? { reasoning: meta.reasoning } : {},
    });
  }
  const override = String(env?.SPEC_LLM_REASONING || "").trim().toLowerCase();
  if (override && override !== "auto") {
    return VALID_REASONING_LEVELS.has(override) ? override : undefined;
  }
  const provider = String(model?.provider || "");
  const modelId = String(model?.modelId || "");
  if (provider.startsWith("google.") && GOOGLE_LEVEL_REASONING_RE.test(modelId)) {
    return MINIMAL_REASONING_MODELS_RE.test(modelId) ? "minimal" : "low";
  }
  return undefined;
}

export async function streamModelText({
  model,
  instructions,
  messages,
  prompt,
  reasoning,
  providerOptions,
  timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
  abortSignal,
  onReasoningDelta,
  onTextDelta,
}) {
  const effectiveReasoning = reasoning === undefined ? inferDefaultReasoningForModel(model) : reasoning;
  const effectiveSignal =
    abortSignal || (Number.isFinite(timeoutMs) && timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined);

  let effectiveProviderOptions = providerOptions;
  const isGoogleInteractions = String(model?.provider || "") === "google.generative-ai.interactions";
  if (isGoogleInteractions && onReasoningDelta && effectiveReasoning && effectiveReasoning !== "none") {
    const prevGoogle = effectiveProviderOptions?.google || {};
    if (prevGoogle.thinkingSummaries === undefined) {
      effectiveProviderOptions = {
        ...effectiveProviderOptions,
        google: { ...prevGoogle, thinkingSummaries: "auto" },
      };
    }
  }

  const result = streamText({
    model,
    instructions,
    ...(messages ? { messages } : { prompt }),
    ...(effectiveReasoning ? { reasoning: effectiveReasoning } : {}),
    ...(effectiveProviderOptions ? { providerOptions: effectiveProviderOptions } : {}),
    ...(effectiveSignal ? { abortSignal: effectiveSignal } : {}),
  });

  let fullText = "";
  for await (const part of result.fullStream) {
    if (part.type === "reasoning-delta") {
      onReasoningDelta?.(part.text || "");
    } else if (part.type === "text-delta") {
      const chunk = part.text || "";
      if (chunk) {
        fullText += chunk;
        onTextDelta?.(chunk);
      }
    } else if (part.type === "error") {
      throw part.error instanceof Error ? part.error : new Error(String(part.error));
    }
  }
  if (!fullText) {
    fullText = await result.text;
  }
  return fullText;
}

export const MODEL_CATALOG = {
  google: {
    label: "Google Gemini",
    defaultModel: "gemini-helium",
    defaultGoogleApi: "interactions",
    envKeys: ["GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"],
    models: [
      { id: "gemini-helium", label: "Gemini Helium (Default: fast coding, parallel agents & low latency)", alias: "helium" },
      { id: "gemini-4-carbon", label: "Gemini 4 Carbon (Frontier reasoning & architecture)", alias: "carbon" },
      { id: "gemini-4-neon", label: "Gemini 4 Neon (Deep planning & long-spec analysis)", alias: "neon" },
      { id: "gemini-4-argon", label: "Gemini 4 Argon (Heavy coding & formal logic)", alias: "argon" },
      { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen (Previous workhorse, succeeded by Helium)", alias: "hydrogen" },
      { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (Speed-first workhorse)", alias: "3.8-flash" },
      { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (Ultra-low latency & free tier)", alias: "flash-lite" },
    ],
  },
  anthropic: {
    label: "Anthropic Claude",
    defaultModel: "claude-sonnet-5-6",
    envKeys: ["ANTHROPIC_API_KEY"],
    models: [
      { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6 (Default: fast coding & balanced)", alias: "sonnet" },
      { id: "claude-opus-5-6", label: "Claude Opus 5.6 (Frontier coding & agents)", alias: "opus" },
      { id: "claude-fable-5-2", label: "Claude Fable 5.2 (Long-horizon reasoning)", alias: "fable" },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (Low-latency utility)", alias: "haiku" },
    ],
  },
  openai: {
    label: "OpenAI",
    defaultModel: "gpt-6.2-sol",
    envKeys: ["OPENAI_API_KEY"],
    models: [
      { id: "gpt-6.2-sol", label: "GPT-6.2 Sol (Default: balanced coding & agents)", alias: "sol" },
      { id: "gpt-6.3-astra", label: "GPT-6.3 Astra (Frontier reasoning, code & multimodal)", alias: "astra" },
      { id: "gpt-6.1-terra", label: "GPT-6.1 Terra (Fast general & computer use)", alias: "terra" },
      { id: "gpt-6-luna", label: "GPT-6 Luna (High-throughput / low cost)", alias: "luna" },
      { id: "gpt-6.1-sol", label: "GPT-6.1 Sol (Previous Sol snapshot)", alias: "gpt-6.1-sol" },
    ],
  },
  groq: {
    label: "Groq",
    defaultModel: "openai/gpt-oss-120b",
    envKeys: ["GROQ_API_KEY"],
    models: [
      { id: "openai/gpt-oss-120b", label: "GPT-OSS 120B (Default: frontier open-weight)", alias: "gpt-oss-120b" },
      { id: "openai/gpt-oss-20b", label: "GPT-OSS 20B (~1000 tok/s structured code)", alias: "gpt-oss-20b" },
      { id: "qwen/qwen3-32b", label: "Qwen 3 32B", alias: "qwen3-32b" },
      { id: "meta-llama/llama-4-maverick-17b-128e-instruct", label: "Llama 4 Maverick 17B", alias: "llama-4-maverick" },
      { id: "llama-3.3-70b-versatile", label: "Llama 3.3 70B Versatile", alias: "llama-3.3-70b" },
    ],
  },
  ollama: {
    label: "Ollama (Local)",
    defaultModel: "qwen3-coder:latest",
    envKeys: ["OLLAMA_BASE_URL"],
    models: [
      { id: "qwen3-coder:latest", label: "Qwen3 Coder (Default local coder)", alias: "qwen3-coder" },
      { id: "qwen2.5-coder:14b", label: "Qwen2.5 Coder 14B" },
      { id: "deepseek-r1:14b", label: "DeepSeek R1 14B" },
    ],
  },
  mock: {
    label: "Offline Deterministic Mock",
    defaultModel: "deterministic-mock-v1",
    envKeys: [],
    models: [
      { id: "deterministic-mock-v1", label: "Deterministic Spec Verifier Synthesizer", alias: "mock" },
    ],
  },
};

export const MODEL_ALIASES = Object.freeze(
  Object.entries(MODEL_CATALOG).reduce((acc, [provider, cfg]) => {
    for (const m of cfg.models) {
      if (m.alias) acc[m.alias.toLowerCase()] = { provider, model: m.id };
    }
    return acc;
  }, {}),
);

export function detectAvailableProviders(env = process.env) {
  return {
    google: Boolean(env.GEMINI_API_KEY || env.GOOGLE_GENERATIVE_AI_API_KEY),
    anthropic: Boolean(env.ANTHROPIC_API_KEY),
    openai: Boolean(env.OPENAI_API_KEY),
    groq: Boolean(env.GROQ_API_KEY),
    ollama: Boolean(env.OLLAMA_BASE_URL),
    mock: true,
  };
}

function inferProviderFromModelId(modelId) {
  const m = String(modelId || "").toLowerCase();
  if (!m) return null;
  if (m.startsWith("gemini-")) return "google";
  if (m.startsWith("claude-")) return "anthropic";
  if (m.startsWith("openai/gpt-oss") || m.startsWith("llama-") || m.startsWith("meta-llama/") || m.startsWith("qwen/")) {
    return "groq";
  }
  if (m.startsWith("gpt-6") || m.startsWith("gpt-5") || m.startsWith("gpt-4") || m.startsWith("o3") || m.startsWith("o4")) {
    return "openai";
  }
  if (m === "deterministic-mock-v1") return "mock";
  return null;
}

function normalizeProviderName(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  if (s === "gemini") return "google";
  return Object.prototype.hasOwnProperty.call(MODEL_CATALOG, s) ? s : "";
}

function resolveGoogleApiMode(opts = {}, env = process.env) {
  const raw = String(opts.googleApi || env.SPEC_GOOGLE_API || "interactions").trim().toLowerCase();
  return raw === "generatecontent" || raw === "generate-content" ? "generateContent" : "interactions";
}

export function resolveProvider(env = process.env, opts = {}) {
  let requestedProvider = normalizeProviderName(opts.provider || env.SPEC_LLM_PROVIDER || "");
  let requestedModel = String(opts.model || env.SPEC_LLM_MODEL || "").trim();

  if (opts.mock === true || requestedProvider === "mock" || requestedModel.toLowerCase() === "mock") {
    return { provider: "mock", model: MODEL_CATALOG.mock.defaultModel, googleApi: null };
  }

  if (requestedModel) {
    const aliasHit = MODEL_ALIASES[requestedModel.toLowerCase()];
    if (aliasHit) {
      requestedModel = aliasHit.model;
      if (!requestedProvider) requestedProvider = aliasHit.provider;
    } else if (!requestedProvider) {
      requestedProvider = inferProviderFromModelId(requestedModel) || "";
    }
  }

  let provider = requestedProvider;
  if (!provider) {
    if (env.GEMINI_API_KEY || env.GOOGLE_GENERATIVE_AI_API_KEY) provider = "google";
    else if (env.ANTHROPIC_API_KEY) provider = "anthropic";
    else if (env.OPENAI_API_KEY) provider = "openai";
    else if (env.GROQ_API_KEY) provider = "groq";
    else if (env.OLLAMA_BASE_URL) provider = "ollama";
    else provider = "mock";
  }

  if (provider === "mock") {
    return { provider: "mock", model: MODEL_CATALOG.mock.defaultModel, googleApi: null };
  }

  const catalogEntry = MODEL_CATALOG[provider];
  const model = requestedModel || catalogEntry.defaultModel;
  const googleApi = provider === "google" ? resolveGoogleApiMode(opts, env) : null;
  const resolved = { provider, model, googleApi };
  const explicitReasoning = String(opts?.reasoning || env?.SPEC_LLM_REASONING || "").trim().toLowerCase();
  providerReasoningMap.set(resolved, {
    reasoning: explicitReasoning || "auto",
    env,
  });
  return resolved;
}

export function createModelInstance(config, env = process.env) {
  let instance;
  switch (config.provider) {
    case "google": {
      const apiKey = env.GEMINI_API_KEY || env.GOOGLE_GENERATIVE_AI_API_KEY;
      const google = createGoogleGenerativeAI({ apiKey });
      if (config.googleApi !== "generateContent" && typeof google.interactions === "function") {
        instance = google.interactions(config.model);
      } else {
        instance = google(config.model);
      }
      break;
    }
    case "groq":
      instance = createGroq({ apiKey: env.GROQ_API_KEY })(config.model);
      break;
    case "anthropic":
      instance = createAnthropic({ apiKey: env.ANTHROPIC_API_KEY })(config.model);
      break;
    case "openai":
      instance = createOpenAI({ apiKey: env.OPENAI_API_KEY })(config.model);
      break;
    case "ollama": {
      const baseURL = String(env.OLLAMA_BASE_URL || "http://127.0.0.1:11434/v1").replace(/\/+$/, "");
      const ollama = createOpenAI({ baseURL, apiKey: env.OLLAMA_API_KEY || "ollama" });
      instance = typeof ollama.chat === "function" ? ollama.chat(config.model) : ollama(config.model);
      break;
    }
    default:
      throw new Error(`Unsupported LLM provider: ${config.provider}`);
  }
  if (instance && typeof instance === "object") {
    const attached = config && typeof config === "object" ? providerReasoningMap.get(config) : null;
    modelReasoningMap.set(instance, {
      providerInfo: config,
      reasoning: attached?.reasoning || String(config?.reasoning || "").trim().toLowerCase(),
      env: attached?.env || env,
    });
  }
  return instance;
}

export function stripCodeFences(raw) {
  const s = String(raw || "").trim();
  const m = /^```(?:js|javascript)?\s*\n([\s\S]*?)\n```\s*$/i.exec(s);
  return m ? m[1].trim() : s;
}

function buildSystemPrompt(spec, transportSchema) {
  const isPureJs = !transportSchema;
  return [
    "You synthesize concise, self-contained browser JavaScript IIFE shims implementing a requested Web API on window.* or navigator.*.",
    "Rules:",
    "1. Return ONLY raw JavaScript code wrapped in an IIFE (() => { ... })(). No markdown fences, no commentary, no unnecessary boilerplate.",
    "2. Never invent Node.js imports, fetch calls to host endpoints, or dynamic eval.",
    isPureJs
      ? "3. Pure browser JavaScript primitive: make ZERO calls to window.__specRuntimeCall or window.__specRuntimeSubscribe."
      : "3. Use ONLY window.__specRuntimeCall(transport, method, params) and window.__specRuntimeSubscribe(transport, method, params, onEvent) for host communication.",
    "4. Always mount the interface cleanly at Target mount using Object.defineProperty(targetObj, leafProp, { value: impl, configurable: true, enumerable: true, writable: true }).",
    "5. Honor AbortSignal cleanly so aborting unsubscribes host streams immediately.",
    "6. Match standard WebIDL validation and TypeError checks strictly while keeping the code compact and fast to parse.",
    "",
    `Target mount: ${spec.mount}`,
    isPureJs
      ? "Target transport: none (pure browser JavaScript)"
      : `Target transport: ${transportSchema.name} (v${transportSchema.schemaVersion})`,
    "Transport RPC Schema:",
    isPureJs ? "(none — pure browser JavaScript)" : transportSchema.schemaText,
  ].join("\n");
}

export async function synthesizeAndVerify(spec, { router, llmOptions = {}, env = process.env, job = null } = {}) {
  const start = Date.now();
  const providerInfo = resolveProvider(env, llmOptions);
  const isPureSoftware = !spec.transport || spec.transport === "none" || spec.transport === "pure-js";
  const transportSchema = isPureSoftware ? null : router.getTransportSchema(spec.transport);
  if (!isPureSoftware && !transportSchema) {
    throw new Error(`Unknown capability transport: ${spec.transport}`);
  }

  if (providerInfo.provider === "mock") {
    job?.stage("llm-connect", `Synthesizing ${spec.mount} with offline deterministic mock`);
    const code = synthesizeMock(spec);
    job?.stage("streaming", `Streaming deterministic shim for ${spec.mount}`);
    job?.codeDelta(code, 1);
    job?.stage("verify", `Verifying ${spec.mount} inside isolated node:vm sandbox`);
    const verification = await verifySynthesizedShim(spec, code);
    job?.verify(verification, 1);
    if (!verification.ok) {
      throw new Error(`Mock synthesizer verification failed for ${spec.mount}: ${verification.error}`);
    }
    return {
      code,
      provider: providerInfo.provider,
      model: providerInfo.model,
      attempts: 1,
      verification,
      synthesisMs: Date.now() - start,
    };
  }

  const model = createModelInstance(providerInfo, env);
  const instructions = buildSystemPrompt(spec, transportSchema);
  const messages = [
    {
      role: "user",
      content: `Synthesize the browser shim for this ${spec.format} specification:\n\n${spec.text}`,
    },
  ];

  let lastVerification = null;
  let lastCode = "";
  const maxAttempts = 3;
  const apiTag = providerInfo.googleApi ? ` (${providerInfo.googleApi})` : "";

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (attempt > 1) job?.resetAttempt(attempt, maxAttempts);
    job?.stage("llm-connect", `Connecting to ${providerInfo.provider}/${providerInfo.model}${apiTag} (attempt ${attempt}/${maxAttempts})`);

    let seenReasoning = false;
    let seenText = false;
    const reasoning = resolveSynthesisReasoning(providerInfo, { attempt, task: "synthesize", env, llmOptions });
    const raw = await streamModelText({
      model,
      instructions,
      messages,
      reasoning,
      onReasoningDelta: (chunk) => {
        if (!seenReasoning && chunk) {
          seenReasoning = true;
          job?.stage("reasoning", `${providerInfo.model} reasoning...`);
        }
        job?.reasoningDelta(chunk, attempt);
      },
      onTextDelta: (chunk) => {
        if (!seenText && chunk) {
          seenText = true;
          job?.stage("streaming", `Streaming JavaScript from ${providerInfo.model}...`);
        }
        job?.codeDelta(chunk, attempt);
      },
    });

    lastCode = stripCodeFences(raw);
    job?.stage("verify", `Verifying ${spec.mount} in isolated node:vm (attempt ${attempt}/${maxAttempts})`);
    lastVerification = await verifySynthesizedShim(spec, lastCode);
    job?.verify(lastVerification, attempt);
    if (lastVerification.ok) {
      return {
        code: lastCode,
        provider: providerInfo.provider,
        model: providerInfo.model,
        attempts: attempt,
        verification: lastVerification,
        synthesisMs: Date.now() - start,
      };
    }
    messages.push(
      { role: "assistant", content: lastCode },
      {
        role: "user",
        content: `Verification failed with:\n${lastVerification.error}\nFix all assertion failures and return only valid raw JS code inside an IIFE.`,
      },
    );
  }

  throw new Error(
    `LLM synthesis (${providerInfo.provider}/${providerInfo.model}) failed verification after ${maxAttempts} attempts: ${lastVerification?.error}`,
  );
}
