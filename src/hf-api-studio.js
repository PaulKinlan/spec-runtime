import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseWebIdlContract } from "./idl-studio.js";
import { resolveProvider, streamModelText } from "./llm-bridge.js";
import { sha256Hex } from "./spec-parser.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PKG_ROOT = path.resolve(THIS_DIR, "..");

export const HF_MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
export const TRANSFORMERS_JS_CDN_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.5";
export const ONNXRUNTIME_WEB_CDN_URL = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/ort.webgpu.min.mjs";
export const HF_INFERENCE_ROUTER_BASE = "https://router.huggingface.co/hf-inference/models";
export const HF_RUNTIME_MODES = Object.freeze(["transformers-js", "webgpu-kernel", "hf-inference"]);

function deepFreeze(value) {
  if (!value || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

function makeCodedError(Ctor, code, message) {
  const err = new Ctor(`${code}: ${message}`);
  err.code = code;
  return err;
}

export const CURATED_HF_MODELS = deepFreeze([
  {
    slug: "qwen-tiny-llm",
    name: "Qwen2.5 0.5B Instruct",
    hfId: "onnx-community/Qwen2.5-0.5B-Instruct",
    task: "text-generation",
    modality: "text",
    backend: "webgpu",
    dtype: "q4f16",
    sizeMB: 500,
    runtime: "transformers.js",
    blurb: "Compact instruction-following text generation model for client-side WebGPU or WASM execution.",
    suggestedMount: "navigator.ai.languageModel",
  },
  {
    slug: "whisper-speech-to-text",
    name: "Whisper Base Timestamped",
    hfId: "onnx-community/whisper-base_timestamped",
    task: "automatic-speech-recognition",
    modality: "audio",
    backend: "webgpu",
    dtype: "q8",
    sizeMB: 120,
    runtime: "transformers.js",
    blurb: "Automatic speech recognition emitting transcripts and word-level timestamps.",
    suggestedMount: "navigator.ai.speechRecognizer",
  },
  {
    slug: "kokoro-text-to-speech",
    name: "Kokoro 82M v1.0 ONNX",
    hfId: "onnx-community/Kokoro-82M-v1.0-ONNX",
    task: "text-to-speech",
    modality: "audio",
    backend: "webgpu",
    dtype: "q8",
    sizeMB: 90,
    runtime: "transformers.js",
    blurb: "Neural speech synthesis generating PCM audio waveforms locally in browser WebGPU/WASM.",
    suggestedMount: "navigator.ai.speechSynthesizer",
  },
  {
    slug: "minilm-embeddings",
    name: "all-MiniLM-L6 v2",
    hfId: "Xenova/all-MiniLM-L6-v2",
    task: "feature-extraction",
    modality: "embeddings",
    backend: "wasm",
    dtype: "q8",
    sizeMB: 25,
    runtime: "transformers.js",
    blurb: "Dense 384-dimensional sentence embeddings for client-side similarity and retrieval.",
    suggestedMount: "navigator.ai.embedder",
  },
  {
    slug: "detr-object-detection",
    name: "DETR ResNet-50",
    hfId: "Xenova/detr-resnet-50",
    task: "object-detection",
    modality: "vision",
    backend: "wasm",
    dtype: "q8",
    sizeMB: 160,
    runtime: "transformers.js",
    blurb: "End-to-end transformer object detector outputting labeled bounding boxes and confidence scores.",
    suggestedMount: "navigator.ai.objectDetector",
  },
  {
    slug: "sentiment-classifier",
    name: "DistilBERT SST-2",
    hfId: "Xenova/distilbert-base-uncased-finetuned-sst-2-english",
    task: "text-classification",
    modality: "text",
    backend: "wasm",
    dtype: "q8",
    sizeMB: 65,
    runtime: "transformers.js",
    blurb: "Sequence classifier producing normalized positive and negative label scores for text.",
    suggestedMount: "navigator.ai.textClassifier",
  },
  {
    slug: "m2m100-translation",
    name: "M2M100 418M",
    hfId: "Xenova/m2m100_418M",
    task: "translation",
    modality: "text",
    backend: "wasm",
    dtype: "q8",
    sizeMB: 470,
    runtime: "transformers.js",
    blurb: "Direct multilingual translation model across 100 languages without an English pivot.",
    suggestedMount: "navigator.ai.translator",
  },
  {
    slug: "smolvlm-vision-language",
    name: "SmolVLM 256M Instruct",
    hfId: "HuggingFaceTB/SmolVLM-256M-Instruct",
    task: "image-text-to-text",
    modality: "vision-language",
    backend: "webgpu",
    dtype: "q4f16",
    sizeMB: 250,
    runtime: "transformers.js",
    blurb: "Compact multimodal vision-language model answering prompts over image inputs.",
    suggestedMount: "navigator.ai.visionLanguage",
  },
  {
    slug: "clip-zero-shot-image",
    name: "CLIP ViT-Base Patch16",
    hfId: "Xenova/clip-vit-base-patch16",
    task: "zero-shot-image-classification",
    modality: "vision",
    backend: "wasm",
    dtype: "q8",
    sizeMB: 90,
    runtime: "transformers.js",
    blurb: "Zero-shot image classifier scoring images against arbitrary caller-provided label arrays.",
    suggestedMount: "navigator.ai.zeroShotVision",
  },
  {
    slug: "depth-anything",
    name: "Depth Anything v2 Small",
    hfId: "onnx-community/depth-anything-v2-small",
    task: "depth-estimation",
    modality: "vision",
    backend: "webgpu",
    dtype: "fp16",
    sizeMB: 100,
    runtime: "transformers.js",
    blurb: "Monocular depth estimation predicting per-pixel relative depth statistics for an image.",
    suggestedMount: "navigator.ai.depthEstimator",
  },
]);

const TASK_TO_MOUNT = Object.freeze({
  "text-generation": { mount: "navigator.ai.languageModel", iface: "AILanguageModelFactory", method: "prompt" },
  "automatic-speech-recognition": { mount: "navigator.ai.speechRecognizer", iface: "AISpeechRecognizerFactory", method: "transcribe" },
  "text-to-speech": { mount: "navigator.ai.speechSynthesizer", iface: "AISpeechSynthesizerFactory", method: "synthesize" },
  "feature-extraction": { mount: "navigator.ai.embedder", iface: "AIEmbedderFactory", method: "embed" },
  "sentence-similarity": { mount: "navigator.ai.embedder", iface: "AIEmbedderFactory", method: "embed" },
  "object-detection": { mount: "navigator.ai.objectDetector", iface: "AIObjectDetectorFactory", method: "detect" },
  "image-segmentation": { mount: "navigator.ai.objectDetector", iface: "AIObjectDetectorFactory", method: "detect" },
  "text-classification": { mount: "navigator.ai.textClassifier", iface: "AITextClassifierFactory", method: "classify" },
  "zero-shot-classification": { mount: "navigator.ai.textClassifier", iface: "AITextClassifierFactory", method: "classify" },
  translation: { mount: "navigator.ai.translator", iface: "AITranslatorFactory", method: "translate" },
  "image-text-to-text": { mount: "navigator.ai.visionLanguage", iface: "AIVisionLanguageFactory", method: "describe" },
  "image-to-text": { mount: "navigator.ai.visionLanguage", iface: "AIVisionLanguageFactory", method: "describe" },
  "any-to-any": { mount: "navigator.ai.visionLanguage", iface: "AIVisionLanguageFactory", method: "describe" },
  "zero-shot-image-classification": { mount: "navigator.ai.zeroShotVision", iface: "AIZeroShotVisionFactory", method: "classifyImage" },
  "image-classification": { mount: "navigator.ai.zeroShotVision", iface: "AIZeroShotVisionFactory", method: "classifyImage" },
  "depth-estimation": { mount: "navigator.ai.depthEstimator", iface: "AIDepthEstimatorFactory", method: "estimateDepth" },
  summarization: { mount: "navigator.ai.languageModel", iface: "AILanguageModelFactory", method: "prompt" },
  "question-answering": { mount: "navigator.ai.languageModel", iface: "AILanguageModelFactory", method: "prompt" },
  "fill-mask": { mount: "navigator.ai.languageModel", iface: "AILanguageModelFactory", method: "prompt" },
});

const HF_SORT_MAP = Object.freeze({
  downloads: "downloads",
  trending: "trendingScore",
  likes: "likes",
  recent: "lastModified",
});

const HF_SOURCE_SET = new Set(["transformers-js", "onnx", "hub", "curated"]);
const HF_HUB_CACHE_TTL_MS = 60_000;
const HF_HUB_CACHE_MAX = 64;
const hubSearchCache = new Map();

function inferModalityFromTask(task) {
  const t = String(task || "").toLowerCase();
  if (t === "automatic-speech-recognition" || t === "text-to-speech" || t === "audio-classification") return "audio";
  if (t === "feature-extraction" || t === "sentence-similarity") return "embeddings";
  if (t === "image-text-to-text" || t === "image-to-text" || t === "any-to-any") return "vision-language";
  if (t === "object-detection" || t === "image-segmentation" || t === "zero-shot-image-classification" || t === "image-classification" || t === "depth-estimation") return "vision";
  return "text";
}

function inferBackendFromTask(task) {
  return (
    task === "text-generation" ||
    task === "automatic-speech-recognition" ||
    task === "image-text-to-text" ||
    task === "image-to-text" ||
    task === "any-to-any" ||
    task === "text-to-speech" ||
    task === "depth-estimation"
  ) ? "webgpu" : "wasm";
}

function extractLicenseFromTags(tags) {
  if (!Array.isArray(tags)) return null;
  for (const tag of tags) {
    const s = String(tag || "").trim();
    if (s.toLowerCase().startsWith("license:") && s.length > 8) {
      return s.slice(8);
    }
  }
  return null;
}

function extractCompactTags(tags, task) {
  if (!Array.isArray(tags)) return [];
  const out = [];
  const seen = new Set();
  const taskLower = String(task || "").toLowerCase();
  for (const rawTag of tags) {
    const t = String(rawTag || "").trim();
    if (!t || t.length > 26) continue;
    const low = t.toLowerCase();
    if (
      low === taskLower ||
      low === "endpoints_compatible" ||
      low === "autotrain_compatible" ||
      low === "custom_code" ||
      low === "conversational" ||
      low === "model-index" ||
      low === "eval-results" ||
      low.startsWith("region:") ||
      low.startsWith("license:") ||
      low.startsWith("base_model:") ||
      low.startsWith("arxiv:") ||
      low.startsWith("dataset:") ||
      low.startsWith("deploy:")
    ) {
      continue;
    }
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(t);
    if (out.length >= 4) break;
  }
  return out;
}

function normalizeHubModelEntry(raw, curatedMap, catalogMap) {
  const hfId = String(raw?.id || raw?.modelId || "").trim();
  if (!hfId || !HF_MODEL_ID_RE.test(hfId)) return null;
  const key = hfId.toLowerCase();
  const curated = curatedMap.get(key) || null;
  const catalogHit = catalogMap.get(key) || null;
  const [author, repoName] = hfId.split("/");
  const tags = Array.isArray(raw?.tags) ? raw.tags : [];
  const task =
    String(raw?.pipeline_tag || "").trim() ||
    curated?.task ||
    catalogHit?.task ||
    inferTaskFromModelIdOrTags(hfId, tags);
  const backend = curated?.backend || catalogHit?.backend || inferBackendFromTask(task);
  const dtype = curated?.dtype || catalogHit?.dtype || (backend === "webgpu" ? "q4f16" : "q8");
  const libraryName = raw?.library_name ? String(raw.library_name).trim() : null;
  const transformersJsReady =
    Boolean(curated || catalogHit) ||
    libraryName === "transformers.js" ||
    tags.some((t) => String(t).toLowerCase() === "transformers.js");
  const onnxReady =
    transformersJsReady ||
    tags.some((t) => String(t).toLowerCase() === "onnx");
  const license = extractLicenseFromTags(tags);
  const compactTags = extractCompactTags(tags, task);
  const blurb =
    curated?.blurb ||
    catalogHit?.blurb ||
    (compactTags.length
      ? `${task} model by ${author} (${compactTags.slice(0, 3).join(", ")}).`
      : `Hugging Face ${task} model published by ${author}.`);

  return {
    hfId,
    author,
    slug: (curated?.slug || catalogHit?.slug || hfId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")).slice(0, 60),
    name: curated?.name || catalogHit?.name || repoName || hfId,
    task,
    modality: curated?.modality || catalogHit?.modality || inferModalityFromTask(task),
    backend,
    dtype,
    sizeMB: curated?.sizeMB ?? catalogHit?.sizeMB ?? null,
    runtime: curated?.runtime || catalogHit?.runtime || (transformersJsReady ? "transformers.js" : libraryName || "huggingface"),
    blurb,
    downloads: typeof raw?.downloads === "number" ? raw.downloads : null,
    likes: typeof raw?.likes === "number" ? raw.likes : null,
    trendingScore: typeof raw?.trendingScore === "number" ? raw.trendingScore : null,
    lastModified: raw?.lastModified || raw?.createdAt || null,
    libraryName,
    license,
    onnxReady,
    transformersJsReady,
    gated: Boolean(raw?.gated),
    tags: compactTags,
    curated: Boolean(curated),
    sourceCatalog: curated ? "curated" : catalogHit ? "webai.show" : "huggingface-hub",
    suggestedMount: TASK_TO_MOUNT[task]?.mount || "navigator.ai.model",
    hubUrl: `https://huggingface.co/${hfId}`,
  };
}

let cachedCatalog = { path: null, mtimeMs: 0, entries: null };

function defaultWebAiCatalogPath() {
  const envPath = String(process.env.WEBAI_MODELS_JSON || "").trim();
  if (envPath) return envPath;
  return path.resolve(PKG_ROOT, "..", "..", "..", "web-ai-showcase", "models.json");
}

function loadWebAiCatalogIndex(catalogPath = defaultWebAiCatalogPath()) {
  if (!catalogPath) return { available: false, total: 0, entries: [] };
  try {
    const stat = fs.statSync(catalogPath);
    if (cachedCatalog.entries && cachedCatalog.path === catalogPath && cachedCatalog.mtimeMs === stat.mtimeMs) {
      return { available: true, total: cachedCatalog.entries.length, entries: cachedCatalog.entries };
    }
    const raw = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
    const rows = Array.isArray(raw) ? raw : Array.isArray(raw?.models) ? raw.models : Object.values(raw || {});
    const compact = [];
    for (const row of rows) {
      const hfId = String(row?.hfId || "").trim();
      if (!hfId || !HF_MODEL_ID_RE.test(hfId)) continue;
      compact.push({
        slug: String(row.slug || "").trim(),
        name: String(row.name || hfId).trim(),
        hfId,
        task: String(row.task || "text-generation").trim(),
        modality: String(row.modality || "").trim(),
        backend: String(row.backend || "wasm").trim(),
        dtype: String(row.dtype || "q8").trim(),
        sizeMB: Number.isFinite(Number(row.sizeMB)) ? Number(row.sizeMB) : null,
        runtime: String(row.runtime || "transformers.js").trim(),
        status: String(row.status || "").trim(),
        blurb: String(row.blurb || "").trim().slice(0, 240),
      });
    }
    cachedCatalog = { path: catalogPath, mtimeMs: stat.mtimeMs, entries: compact };
    return { available: true, total: compact.length, entries: compact };
  } catch {
    return { available: false, total: 0, entries: [] };
  }
}

export function normalizeHfModelId(raw) {
  if (typeof raw !== "string") {
    throw makeCodedError(TypeError, "InvalidHfModelId", "Model identifier must be a string such as 'Xenova/all-MiniLM-L6-v2'");
  }
  let candidate = raw.trim();
  if (!candidate) {
    throw makeCodedError(TypeError, "InvalidHfModelId", "Model identifier must not be empty");
  }
  if (/^https?:\/\//i.test(candidate)) {
    let url;
    try {
      url = new URL(candidate);
    } catch {
      throw makeCodedError(TypeError, "InvalidHfModelId", `Invalid Hugging Face URL '${raw}'`);
    }
    if (url.hostname !== "huggingface.co" && url.hostname !== "www.huggingface.co") {
      throw makeCodedError(TypeError, "InvalidHfModelId", "URL must point to huggingface.co");
    }
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length < 2) {
      throw makeCodedError(TypeError, "InvalidHfModelId", "Hugging Face URL must include owner/model");
    }
    candidate = `${parts[0]}/${parts[1]}`;
  }
  if (candidate.includes("..") || candidate.includes("\\") || candidate.includes("?") || candidate.includes("#")) {
    throw makeCodedError(TypeError, "InvalidHfModelId", `Model identifier '${raw}' contains disallowed characters`);
  }
  if (!HF_MODEL_ID_RE.test(candidate)) {
    throw makeCodedError(
      TypeError,
      "InvalidHfModelId",
      `Expected 'owner/model' (matching ${HF_MODEL_ID_RE}), got '${raw}'`,
    );
  }
  return candidate;
}

export function inferTaskFromModelIdOrTags(hfId, tags = []) {
  const text = `${hfId} ${(Array.isArray(tags) ? tags : []).join(" ")}`.toLowerCase();
  if (/whisper|wav2vec|parakeet|asr|speech-recognition/.test(text)) return "automatic-speech-recognition";
  if (/kokoro|bark|mms-tts|speecht5|tts|text-to-speech/.test(text)) return "text-to-speech";
  if (/minilm|bge|e5-|gte-|embed|sentence-similarity|feature-extraction/.test(text)) return "feature-extraction";
  if (/smolvlm|qwen.*vl|florence|llava|moondream|image-text-to-text|vlm|any-to-any/.test(text)) return "image-text-to-text";
  if (/depth-anything|depth-estimation|dpt-/.test(text)) return "depth-estimation";
  if (/rmbg|segment|sam2|image-segmentation/.test(text)) return "image-segmentation";
  if (/clip|siglip|zero-shot-image/.test(text)) return "zero-shot-image-classification";
  if (/detr|yolo|rt-detr|owlvit|object-detection/.test(text)) return "object-detection";
  if (/m2m100|nllb|opus-mt|translation/.test(text)) return "translation";
  if (/sst-2|sentiment|roberta.*emotion|text-classification/.test(text)) return "text-classification";
  return "text-generation";
}

function enrichLocalEntry(item, curatedMap) {
  const author = item.hfId.includes("/") ? item.hfId.split("/")[0] : "";
  const isCurated = curatedMap.has(item.hfId);
  return {
    ...item,
    author,
    modality: item.modality || inferModalityFromTask(item.task),
    curated: isCurated,
    onnxReady: true,
    transformersJsReady: true,
    sourceCatalog: isCurated ? "curated" : "webai.show",
    suggestedMount: TASK_TO_MOUNT[item.task]?.mount || "navigator.ai.model",
    hubUrl: `https://huggingface.co/${item.hfId}`,
  };
}

export function searchHfCatalog({
  query = "",
  task = "",
  author = "",
  limit = 24,
  catalogPath = defaultWebAiCatalogPath(),
} = {}) {
  const cleanQuery = String(query || "").trim().toLowerCase();
  const cleanTask = String(task || "").trim().toLowerCase();
  const cleanAuthor = String(author || "").trim().toLowerCase();
  const cap = Math.max(1, Math.min(100, Number(limit) || 24));

  const catalog = loadWebAiCatalogIndex(catalogPath);
  const curatedMap = new Map(CURATED_HF_MODELS.map((m) => [m.hfId, m]));
  const combined = [...CURATED_HF_MODELS];

  if (catalog.available) {
    for (const entry of catalog.entries) {
      if (!curatedMap.has(entry.hfId)) {
        combined.push(entry);
      }
    }
  }

  const results = [];
  for (const item of combined) {
    if (cleanTask && String(item.task || "").toLowerCase() !== cleanTask) continue;
    if (cleanAuthor) {
      const itemAuthor = item.hfId.includes("/") ? item.hfId.split("/")[0].toLowerCase() : "";
      if (itemAuthor !== cleanAuthor) continue;
    }
    if (cleanQuery) {
      const hay = `${item.hfId} ${item.name} ${item.task} ${item.blurb} ${item.slug}`.toLowerCase();
      if (!hay.includes(cleanQuery)) continue;
    }
    results.push(enrichLocalEntry(item, curatedMap));
    if (results.length >= cap) break;
  }

  return {
    curated: CURATED_HF_MODELS,
    catalogAvailable: catalog.available,
    catalogTotal: catalog.total,
    results,
  };
}

function parseNextCursorFromLinkHeader(linkHeader) {
  const raw = String(linkHeader || "").trim();
  if (!raw) return null;
  const parts = raw.split(",");
  for (const part of parts) {
    if (!/;\s*rel=["']?next["']?/i.test(part)) continue;
    const match = /<([^>]+)>/.exec(part);
    if (!match || !match[1]) continue;
    try {
      const nextUrl = new URL(match[1]);
      const cursor = nextUrl.searchParams.get("cursor");
      if (cursor) return cursor;
    } catch {}
  }
  return null;
}

function sortLocalEntries(rows, sortKey, direction) {
  const dir = direction === "asc" ? 1 : -1;
  const copy = [...rows];
  copy.sort((a, b) => {
    if (sortKey === "name") return String(a.name || a.hfId).localeCompare(String(b.name || b.hfId)) * dir;
    if (sortKey === "task") return String(a.task || "").localeCompare(String(b.task || "")) * dir;
    if (sortKey === "likes") return ((Number(a.likes) || 0) - (Number(b.likes) || 0)) * dir;
    if (sortKey === "downloads") return ((Number(a.downloads) || 0) - (Number(b.downloads) || 0)) * dir;
    if (sortKey === "recent") {
      const ta = a.lastModified ? Date.parse(a.lastModified) || 0 : 0;
      const tb = b.lastModified ? Date.parse(b.lastModified) || 0 : 0;
      return (ta - tb) * dir;
    }
    return 0;
  });
  return copy;
}

export async function searchHfHubModels({
  query = "",
  task = "",
  source = "transformers-js",
  sort = "downloads",
  direction = "desc",
  author = "",
  cursor = "",
  limit = 30,
  offline = false,
  fetchImpl = globalThis.fetch,
  timeoutMs = 6000,
  catalogPath = defaultWebAiCatalogPath(),
} = {}) {
  const cleanQuery = String(query || "").trim();
  const cleanTask = String(task || "").trim().toLowerCase();
  const cleanAuthor = String(author || "").trim();
  const cleanCursor = String(cursor || "").trim();
  const cleanDirection = String(direction || "").trim().toLowerCase() === "asc" ? "asc" : "desc";
  const hfDirection = cleanDirection === "asc" ? "1" : "-1";
  const cleanSource = HF_SOURCE_SET.has(String(source || "").trim().toLowerCase())
    ? String(source).trim().toLowerCase()
    : "transformers-js";
  const rawSort = String(sort || "").trim().toLowerCase();
  const cleanSortKey = Object.prototype.hasOwnProperty.call(HF_SORT_MAP, rawSort)
    ? rawSort
    : "downloads";
  const hfSort = HF_SORT_MAP[cleanSortKey];
  const cap = Math.max(1, Math.min(60, Number(limit) || 30));

  if (cleanSource === "curated" || offline || typeof fetchImpl !== "function") {
    const local = searchHfCatalog({
      query: cleanQuery,
      task: cleanTask,
      author: cleanAuthor,
      limit: cap,
      catalogPath,
    });
    return {
      source: cleanSource,
      sort: rawSort === "name" || rawSort === "task" ? rawSort : cleanSortKey,
      direction: cleanDirection,
      author: cleanAuthor,
      liveHub: false,
      hubError: offline ? "offline" : null,
      hasMore: false,
      nextCursor: null,
      ...local,
      results: sortLocalEntries(local.results, rawSort === "name" || rawSort === "task" ? rawSort : cleanSortKey, cleanDirection),
    };
  }

  const useCache = fetchImpl === globalThis.fetch;
  const cacheKey = `${cleanSource}|${cleanSortKey}|${cleanDirection}|${cleanTask}|${cleanAuthor.toLowerCase()}|${cleanQuery.toLowerCase()}|${cleanCursor}|${cap}`;
  if (useCache) {
    const cached = hubSearchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload;
    }
  }

  const catalog = loadWebAiCatalogIndex(catalogPath);
  const curatedMap = new Map(CURATED_HF_MODELS.map((m) => [m.hfId.toLowerCase(), m]));
  const catalogMap = new Map(
    catalog.available ? catalog.entries.map((m) => [m.hfId.toLowerCase(), m]) : [],
  );

  const params = new URLSearchParams();
  if (cleanSource === "transformers-js") params.set("filter", "transformers.js");
  else if (cleanSource === "onnx") params.set("filter", "onnx");
  if (cleanQuery) params.set("search", cleanQuery);
  if (cleanTask) params.set("pipeline_tag", cleanTask);
  if (cleanAuthor) params.set("author", cleanAuthor);
  params.set("sort", hfSort);
  params.set("direction", hfDirection);
  params.set("limit", String(cap));
  if (cleanCursor) params.set("cursor", cleanCursor);

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), Math.max(500, timeoutMs)) : null;

  try {
    const url = `https://huggingface.co/api/models?${params.toString()}`;
    const res = await fetchImpl(url, {
      headers: { accept: "application/json" },
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res || !res.ok) {
      throw new Error(res ? `HTTP ${res.status}` : "No response from Hugging Face Hub");
    }
    const rawList = await res.json();
    if (!Array.isArray(rawList)) {
      throw new Error("Unexpected Hugging Face Hub response format");
    }

    const linkHeader = typeof res.headers?.get === "function" ? res.headers.get("link") : "";
    const nextCursor = parseNextCursorFromLinkHeader(linkHeader);
    const hasMore = Boolean(nextCursor) || rawList.length > cap;
    const seen = new Set();
    const results = [];

    if (!cleanCursor && cleanSource === "transformers-js" && cleanQuery) {
      const localMatches = searchHfCatalog({
        query: cleanQuery,
        task: cleanTask,
        author: cleanAuthor,
        limit: 6,
        catalogPath,
      }).results;
      for (const m of localMatches) {
        const key = m.hfId.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        results.push(m);
      }
    }

    for (const raw of rawList) {
      const normalized = normalizeHubModelEntry(raw, curatedMap, catalogMap);
      if (!normalized) continue;
      const key = normalized.hfId.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(normalized);
      if (results.length >= cap) break;
    }

    const payload = {
      source: cleanSource,
      sort: cleanSortKey,
      direction: cleanDirection,
      author: cleanAuthor,
      liveHub: true,
      hubError: null,
      hasMore,
      nextCursor,
      curated: CURATED_HF_MODELS,
      catalogAvailable: catalog.available,
      catalogTotal: catalog.total,
      results,
    };
    if (useCache) {
      if (hubSearchCache.size >= HF_HUB_CACHE_MAX) {
        const oldestKey = hubSearchCache.keys().next().value;
        hubSearchCache.delete(oldestKey);
      }
      hubSearchCache.set(cacheKey, { expiresAt: Date.now() + HF_HUB_CACHE_TTL_MS, payload });
    }
    return payload;
  } catch (err) {
    const local = searchHfCatalog({
      query: cleanQuery,
      task: cleanTask,
      author: cleanAuthor,
      limit: cap,
      catalogPath,
    });
    return {
      source: cleanSource,
      sort: cleanSortKey,
      direction: cleanDirection,
      author: cleanAuthor,
      liveHub: false,
      fallbackToLocal: true,
      hubError: String(err?.message || err),
      hasMore: false,
      nextCursor: null,
      ...local,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function inspectHfModel(
  rawModelId,
  {
    fetchImpl = globalThis.fetch,
    offline = false,
    timeoutMs = 5000,
    catalogPath = defaultWebAiCatalogPath(),
  } = {},
) {
  const hfId = normalizeHfModelId(rawModelId);
  const curated = CURATED_HF_MODELS.find((m) => m.hfId.toLowerCase() === hfId.toLowerCase()) || null;
  const catalog = loadWebAiCatalogIndex(catalogPath);
  const catalogHit = catalog.available
    ? catalog.entries.find((m) => m.hfId.toLowerCase() === hfId.toLowerCase()) || null
    : null;

  let hubData = null;
  let hubFetched = false;
  let hubError = null;

  if (!offline && typeof fetchImpl === "function") {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), Math.max(500, timeoutMs)) : null;
    try {
      const url = `https://huggingface.co/api/models/${hfId}`;
      const res = await fetchImpl(url, {
        headers: { accept: "application/json" },
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (res?.ok) {
        hubData = await res.json();
        hubFetched = true;
      } else if (res) {
        hubError = `HTTP ${res.status}`;
      }
    } catch (err) {
      hubError = String(err?.message || err);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const tags = Array.isArray(hubData?.tags) ? hubData.tags : [];
  const siblings = Array.isArray(hubData?.siblings) ? hubData.siblings : [];
  const allOnnxFiles = siblings
    .map((s) => String(s?.rfilename || "").trim())
    .filter((name) => /\.onnx$/i.test(name));
  const onnxFileCount = allOnnxFiles.length;
  const onnxFiles = allOnnxFiles.slice(0, 8);
  const transformersJsReady =
    Boolean(curated || catalogHit) ||
    hubData?.library_name === "transformers.js" ||
    tags.some((t) => String(t).toLowerCase() === "transformers.js");
  const onnxReady =
    transformersJsReady ||
    onnxFileCount > 0 ||
    tags.some((t) => /^(onnx|transformers\.js)$/i.test(String(t)));

  const task =
    String(hubData?.pipeline_tag || "").trim() ||
    curated?.task ||
    catalogHit?.task ||
    inferTaskFromModelIdOrTags(hfId, tags);

  const backend =
    curated?.backend ||
    catalogHit?.backend ||
    inferBackendFromTask(task);

  const dtype = curated?.dtype || catalogHit?.dtype || (backend === "webgpu" ? "q4f16" : "q8");
  const name = curated?.name || catalogHit?.name || hfId.split("/")[1] || hfId;
  const author = hfId.includes("/") ? hfId.split("/")[0] : "";
  const license = extractLicenseFromTags(tags);
  const blurb =
    curated?.blurb ||
    catalogHit?.blurb ||
    `Hugging Face '${task}' model (${hfId}) adapted to a WebIDL capability interface.`;

  return {
    hfId,
    author,
    hubUrl: `https://huggingface.co/${hfId}`,
    slug: (curated?.slug || catalogHit?.slug || hfId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")).slice(0, 60),
    name,
    task,
    modality: curated?.modality || catalogHit?.modality || inferModalityFromTask(task),
    backend,
    dtype,
    sizeMB: curated?.sizeMB ?? catalogHit?.sizeMB ?? null,
    runtime: curated?.runtime || catalogHit?.runtime || "transformers.js",
    blurb,
    onnxReady,
    transformersJsReady,
    onnxFileCount,
    onnxFiles,
    license,
    lastModified: hubData?.lastModified || hubData?.createdAt || null,
    libraryName: hubData?.library_name || (onnxReady ? "transformers.js" : "transformers"),
    downloads: typeof hubData?.downloads === "number" ? hubData.downloads : null,
    likes: typeof hubData?.likes === "number" ? hubData.likes : null,
    gated: Boolean(hubData?.gated),
    hubFetched,
    hubError,
    sourceCatalog: curated ? "curated" : catalogHit ? "webai.show" : hubFetched ? "huggingface-hub" : "inferred",
    suggestedMount: TASK_TO_MOUNT[task]?.mount || "navigator.ai.model",
  };
}

function taskContractSpec(task) {
  switch (task) {
    case "automatic-speech-recognition":
      return {
        iface: "AISpeechRecognizerFactory",
        defaultMount: "navigator.ai.speechRecognizer",
        dictName: "ASRResult",
        dictFields: [
          "  DOMString text;",
          "  sequence<object> chunks;",
          "  DOMString modelId;",
          "  DOMString device;",
          "  DOMHighResTimeStamp durationMs;",
        ],
        methods: [
          '  Promise<object> transcribe(DOMString inputOrUrl, optional object options = {});',
        ],
        sampleMethod: "transcribe",
        sampleArgs: '"/audio/sample-command.wav", { timestamps: "word" }',
      };
    case "text-to-speech":
      return {
        iface: "AISpeechSynthesizerFactory",
        defaultMount: "navigator.ai.speechSynthesizer",
        dictName: "TTSSynthesisResult",
        dictFields: [
          "  DOMString voice;",
          "  unsigned long sampleRate;",
          "  unsigned long sampleCount;",
          "  double durationSeconds;",
          "  DOMString modelId;",
          "  DOMString device;",
        ],
        methods: [
          '  Promise<TTSSynthesisResult> synthesize(DOMString text, optional object options = {});',
        ],
        sampleMethod: "synthesize",
        sampleArgs: '"Web API prototype synthesis ready.", { voice: "af_heart" }',
      };
    case "feature-extraction":
    case "sentence-similarity":
      return {
        iface: "AIEmbedderFactory",
        defaultMount: "navigator.ai.embedder",
        dictName: "EmbeddingResult",
        dictFields: [
          "  sequence<double> vector;",
          "  unsigned long dimensions;",
          "  DOMString modelId;",
          "  DOMString device;",
          "  double latencyMs;",
        ],
        methods: [
          "  Promise<EmbeddingResult> embed(DOMString text, optional object options = {});",
          "  double cosineSimilarity(sequence<double> a, sequence<double> b);",
        ],
        sampleMethod: "embed",
        sampleArgs: '"WebIDL capability prototyping in Chrome"',
      };
    case "object-detection":
      return {
        iface: "AIObjectDetectorFactory",
        defaultMount: "navigator.ai.objectDetector",
        dictName: "ObjectDetectionResult",
        dictFields: [
          "  sequence<object> detections;",
          "  unsigned long count;",
          "  DOMString modelId;",
          "  DOMString device;",
          "  double latencyMs;",
        ],
        methods: [
          "  Promise<ObjectDetectionResult> detect(DOMString imageRef, optional object options = {});",
        ],
        sampleMethod: "detect",
        sampleArgs: '"sample://desk-scene", { threshold: 0.7 }',
      };
    case "text-classification":
    case "zero-shot-classification":
      return {
        iface: "AITextClassifierFactory",
        defaultMount: "navigator.ai.textClassifier",
        dictName: "TextClassificationResult",
        dictFields: [
          "  DOMString label;",
          "  double score;",
          "  sequence<object> scores;",
          "  DOMString modelId;",
          "  double latencyMs;",
        ],
        methods: [
          "  Promise<TextClassificationResult> classify(DOMString text, optional object options = {});",
        ],
        sampleMethod: "classify",
        sampleArgs: '"Local client-side WebGPU inference eliminates round-trip latency."',
      };
    case "translation":
      return {
        iface: "AITranslatorFactory",
        defaultMount: "navigator.ai.translator",
        dictName: "TranslationResult",
        dictFields: [
          "  DOMString translatedText;",
          "  DOMString sourceLanguage;",
          "  DOMString targetLanguage;",
          "  DOMString modelId;",
          "  double latencyMs;",
        ],
        methods: [
          "  Promise<TranslationResult> translate(DOMString text, optional object options = {});",
        ],
        sampleMethod: "translate",
        sampleArgs: '"Local inference in the browser", { srcLang: "en", tgtLang: "fr" }',
      };
    case "image-text-to-text":
    case "image-to-text":
      return {
        iface: "AIVisionLanguageFactory",
        defaultMount: "navigator.ai.visionLanguage",
        dictName: "VisionLanguageResult",
        dictFields: [
          "  DOMString text;",
          "  DOMString prompt;",
          "  DOMString modelId;",
          "  DOMString device;",
          "  double latencyMs;",
        ],
        methods: [
          "  Promise<VisionLanguageResult> describe(DOMString imageRef, optional DOMString question = \"Describe this image.\");",
        ],
        sampleMethod: "describe",
        sampleArgs: '"sample://ui-screenshot", "Summarize visible layout elements."',
      };
    case "zero-shot-image-classification":
    case "image-classification":
      return {
        iface: "AIZeroShotVisionFactory",
        defaultMount: "navigator.ai.zeroShotVision",
        dictName: "ImageClassificationResult",
        dictFields: [
          "  DOMString topLabel;",
          "  sequence<object> predictions;",
          "  DOMString modelId;",
          "  double latencyMs;",
        ],
        methods: [
          "  Promise<ImageClassificationResult> classifyImage(DOMString imageRef, sequence<DOMString> candidateLabels);",
        ],
        sampleMethod: "classifyImage",
        sampleArgs: '"sample://browser-ui", ["dashboard", "terminal", "diagram"]',
      };
    case "depth-estimation":
      return {
        iface: "AIDepthEstimatorFactory",
        defaultMount: "navigator.ai.depthEstimator",
        dictName: "DepthEstimationResult",
        dictFields: [
          "  unsigned long width;",
          "  unsigned long height;",
          "  double minDepth;",
          "  double maxDepth;",
          "  DOMString modelId;",
        ],
        methods: [
          "  Promise<DepthEstimationResult> estimateDepth(DOMString imageRef, optional object options = {});",
        ],
        sampleMethod: "estimateDepth",
        sampleArgs: '"sample://desk-scene"',
      };
    case "text-generation":
    default:
      return {
        iface: "AILanguageModelFactory",
        defaultMount: "navigator.ai.languageModel",
        dictName: "PromptResult",
        dictFields: [
          "  DOMString output;",
          "  unsigned long tokensGenerated;",
          "  double tokensPerSecond;",
          "  DOMString modelId;",
          "  DOMString device;",
        ],
        methods: [
          "  Promise<PromptResult> prompt(DOMString input, optional object options = {});",
        ],
        sampleMethod: "prompt",
        sampleArgs: '"List two benefits of WebGPU local inference."',
      };
  }
}

function defaultWgslKernelForTask(task) {
  if (task === "feature-extraction" || task === "sentence-similarity") {
    return `// Custom WebGPU WGSL L2-Normalization Kernel for embeddings
struct Params { count: u32, invNorm: f32 };
@group(0) @binding(0) var<storage, read> inputBuf: array<f32>;
@group(0) @binding(1) var<storage, read_write> outputBuf: array<f32>;
@group(0) @binding(2) var<uniform> params: Params;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= params.count) { return; }
  outputBuf[i] = inputBuf[i] * params.invNorm;
}`;
  }
  if (task === "text-classification" || task === "zero-shot-classification" || task === "zero-shot-image-classification" || task === "image-classification") {
    return `// Custom WebGPU WGSL Logit Softmax / Exp-Scale Kernel
struct Params { count: u32, scale: f32 };
@group(0) @binding(0) var<storage, read> inputBuf: array<f32>;
@group(0) @binding(1) var<storage, read_write> outputBuf: array<f32>;
@group(0) @binding(2) var<uniform> params: Params;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= params.count) { return; }
  let v = clamp(inputBuf[i] - params.scale, -20.0, 20.0);
  outputBuf[i] = exp(v);
}`;
  }
  return `// Custom WebGPU WGSL Elementwise Activation Kernel
struct Params { count: u32, scale: f32 };
@group(0) @binding(0) var<storage, read> inputBuf: array<f32>;
@group(0) @binding(1) var<storage, read_write> outputBuf: array<f32>;
@group(0) @binding(2) var<uniform> params: Params;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= params.count) { return; }
  let x = inputBuf[i] * params.scale;
  outputBuf[i] = x / (1.0 + abs(x));
}`;
}

export async function runHfInference({
  modelId,
  task = "",
  inputs,
  parameters = {},
  fetchImpl = globalThis.fetch,
  env = process.env,
  timeoutMs = 30000,
} = {}) {
  const hfId = normalizeHfModelId(modelId);
  if (typeof fetchImpl !== "function") {
    throw makeCodedError(Error, "HfInferenceError", "No fetch implementation available");
  }
  const token = String(env?.HF_TOKEN || env?.HUGGINGFACE_HUB_TOKEN || "").trim();
  const headers = {
    "content-type": "application/json",
    accept: "application/json",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), Math.max(1000, timeoutMs)) : null;
  const t0 = Date.now();
  try {
    const cleanTask = String(task || "").trim().toLowerCase();
    const useChatEndpoint = cleanTask === "text-generation" && inputs && typeof inputs === "object" && Array.isArray(inputs.messages);
    const url = useChatEndpoint
      ? "https://router.huggingface.co/v1/chat/completions"
      : `${HF_INFERENCE_ROUTER_BASE}/${hfId}`;
    const bodyPayload = useChatEndpoint
      ? { model: hfId, messages: inputs.messages, ...(parameters || {}) }
      : { inputs, ...(parameters && Object.keys(parameters).length ? { parameters } : {}) };

    const res = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(bodyPayload),
      ...(controller ? { signal: controller.signal } : {}),
    });

    const text = await res.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }

    if (res.status === 401 || res.status === 403) {
      throw makeCodedError(
        Error,
        "HfAuthRequired",
        `Hugging Face Router returned HTTP ${res.status} for '${hfId}'. Set HF_TOKEN in your environment and restart spec-runtime.`,
      );
    }
    if (res.status === 503) {
      const est = parsed && typeof parsed === "object" && Number.isFinite(Number(parsed.estimated_time))
        ? Number(parsed.estimated_time)
        : null;
      const err = makeCodedError(
        Error,
        "HfModelLoading",
        `Model '${hfId}' is warming up on Hugging Face Router${est ? ` (~${Math.round(est)}s)` : ""}. Retry shortly.`,
      );
      err.estimatedTime = est;
      throw err;
    }
    if (!res.ok) {
      const detail = parsed && typeof parsed === "object"
        ? String(parsed.error || parsed.message || JSON.stringify(parsed).slice(0, 240))
        : String(parsed || "").slice(0, 240);
      throw makeCodedError(Error, "HfInferenceError", `HTTP ${res.status} from Hugging Face Router: ${detail}`);
    }

    return {
      ok: true,
      modelId: hfId,
      task: cleanTask || null,
      raw: parsed,
      latencyMs: Math.max(1, Date.now() - t0),
      hasToken: Boolean(token),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function buildHfWebIdl({ modelMeta, mount, runtimeMode, contractSpec }) {
  const kernelAttrs = runtimeMode === "webgpu-kernel"
    ? ["  readonly attribute DOMString defaultWgslKernel;"]
    : [];
  const kernelMethods = runtimeMode === "webgpu-kernel"
    ? [
        "  Promise<object> inspectOnnxGraph();",
        "  Promise<object> runKernel(DOMString wgslCode, sequence<double> inputData, optional object options = {});",
      ]
    : [];
  return [
    'enum AIAvailabilityState { "unavailable", "downloadable", "downloading", "available" };',
    'enum AIBackendMode { "webgpu", "wasm", "webgpu-kernel", "hf-inference" };',
    "",
    "dictionary AIModelOptions {",
    "  AIBackendMode device;",
    "  DOMString dtype;",
    "  AbortSignal signal;",
    "};",
    "",
    `dictionary ${contractSpec.dictName} {`,
    ...contractSpec.dictFields,
    "};",
    "",
    "[Exposed=Window]",
    `interface ${contractSpec.iface} : EventTarget {`,
    "  readonly attribute DOMString modelId;",
    "  readonly attribute DOMString task;",
    "  readonly attribute DOMString runtimeMode;",
    "  readonly attribute AIAvailabilityState status;",
    ...kernelAttrs,
    "  Promise<AIAvailabilityState> availability(optional AIModelOptions options = {});",
    "  Promise<object> capabilities();",
    "  Promise<object> create(optional AIModelOptions options = {});",
    ...contractSpec.methods,
    ...kernelMethods,
    "};",
  ].join("\n");
}

function buildHfBrowserShim({ modelMeta, mount, runtimeMode, contractSpec, idl }) {
  const contract = parseWebIdlContract(idl, mount);
  const specHash = sha256Hex(JSON.stringify({ hfId: modelMeta.hfId, mount, runtimeMode, idl })).slice(0, 16);
  const defaultWgsl = defaultWgslKernelForTask(modelMeta.task);

  return `(() => {
  const HF_ID = ${JSON.stringify(modelMeta.hfId)};
  const TASK = ${JSON.stringify(modelMeta.task)};
  const RUNTIME_MODE = ${JSON.stringify(runtimeMode)};
  const PREFERRED_BACKEND = ${JSON.stringify(modelMeta.backend || "wasm")};
  const DEFAULT_DTYPE = ${JSON.stringify(modelMeta.dtype || "q8")};
  const TRANSFORMERS_URL = ${JSON.stringify(TRANSFORMERS_JS_CDN_URL)};
  const ORT_WEB_URL = ${JSON.stringify(ONNXRUNTIME_WEB_CDN_URL)};
  const MOUNT_PATH = ${JSON.stringify(mount)};
  const DEFAULT_WGSL_KERNEL = ${JSON.stringify(defaultWgsl)};

  const et = new EventTarget();
  let currentStatus = RUNTIME_MODE === "hf-inference" ? "available" : "downloadable";
  let loadedPipelinePromise = null;
  let loadedDevice = RUNTIME_MODE === "hf-inference" ? "hf-inference" : PREFERRED_BACKEND;

  async function detectRealBackend(requested) {
    if (RUNTIME_MODE === "hf-inference") return "hf-inference";
    const pref = requested || PREFERRED_BACKEND;
    if ((pref === "webgpu" || RUNTIME_MODE === "webgpu-kernel") && typeof navigator !== "undefined" && navigator.gpu?.requestAdapter) {
      try {
        const adapter = await navigator.gpu.requestAdapter();
        if (adapter) return "webgpu";
      } catch {}
    }
    return "wasm";
  }

  function cosineSimilarity(a, b) {
    const va = Array.isArray(a) ? a : [];
    const vb = Array.isArray(b) ? b : [];
    const len = Math.min(va.length, vb.length);
    if (len === 0) return 0;
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < len; i += 1) {
      const x = Number(va[i]) || 0;
      const y = Number(vb[i]) || 0;
      dot += x * y;
      na += x * x;
      nb += y * y;
    }
    return na > 0 && nb > 0 ? Number((dot / (Math.sqrt(na) * Math.sqrt(nb))).toFixed(6)) : 0;
  }

  function toFlatNumberArray(raw) {
    if (!raw) return [];
    if (raw instanceof Float32Array || raw instanceof Float64Array) return Array.from(raw);
    if (ArrayBuffer.isView(raw) && typeof raw.length === "number") return Array.from(raw);
    if (raw.data && (ArrayBuffer.isView(raw.data) || Array.isArray(raw.data))) return Array.from(raw.data);
    if (Array.isArray(raw)) {
      if (raw.length && Array.isArray(raw[0])) return raw.flat(Infinity).map(Number);
      return raw.map(Number);
    }
    return [];
  }

  function assertNotAborted(options) {
    if (options?.signal?.aborted) {
      const err = new Error("Inference aborted by AbortSignal");
      err.name = "AbortError";
      throw err;
    }
  }

  async function ensureTransformersPipeline(options = {}) {
    if (loadedPipelinePromise) return loadedPipelinePromise;
    currentStatus = "downloading";
    et.dispatchEvent(new CustomEvent("change", { detail: { status: "downloading", hfId: HF_ID, progress: 0 } }));
    loadedPipelinePromise = (async () => {
      const { pipeline, env } = await import(TRANSFORMERS_URL);
      env.allowLocalModels = false;
      loadedDevice = await detectRealBackend(options.device);
      const pipe = await pipeline(TASK, HF_ID, {
        device: loadedDevice,
        dtype: options.dtype || DEFAULT_DTYPE,
        progress_callback: (p) => {
          const pct = typeof p?.progress === "number" ? Math.round(p.progress) : null;
          et.dispatchEvent(new CustomEvent("change", {
            detail: {
              status: p?.status || "progress",
              file: p?.file || "",
              progress: pct,
              loaded: p?.loaded ?? null,
              total: p?.total ?? null,
            },
          }));
          if (typeof options.monitor === "function") options.monitor(p);
        },
      });
      currentStatus = "available";
      et.dispatchEvent(new CustomEvent("change", { detail: { status: "available", hfId: HF_ID, device: loadedDevice, progress: 100 } }));
      return pipe;
    })().catch((err) => {
      loadedPipelinePromise = null;
      currentStatus = "downloadable";
      et.dispatchEvent(new CustomEvent("change", { detail: { status: "error", hfId: HF_ID, error: String(err?.message || err) } }));
      throw err;
    });
    return loadedPipelinePromise;
  }

  async function runWebGpuKernel(wgslCode, inputData, options = {}) {
    if (typeof navigator === "undefined" || !navigator.gpu?.requestAdapter) {
      const err = new Error("WebGPUUnavailableError: navigator.gpu is not available in this browser context.");
      err.name = "WebGPUUnavailableError";
      throw err;
    }
    const code = String(wgslCode || DEFAULT_WGSL_KERNEL);
    const arr = Float32Array.from(Array.isArray(inputData) || ArrayBuffer.isView(inputData) ? inputData : []);
    if (!arr.length) {
      return { output: [], workgroups: 0, latencyMs: 0, device: "webgpu", wgslLines: code.split(/\\r?\\n/).length };
    }
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      const err = new Error("WebGPUUnavailableError: No WebGPU adapter was returned by navigator.gpu.requestAdapter().");
      err.name = "WebGPUUnavailableError";
      throw err;
    }
    const device = await adapter.requestDevice();
    try {
      const byteLength = Math.max(4, arr.byteLength);
      const inputBuf = device.createBuffer({
        size: byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(inputBuf, 0, arr);

      const outputBuf = device.createBuffer({
        size: byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      });
      const readBuf = device.createBuffer({
        size: byteLength,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      });

      let paramFloat = 1.0;
      if (typeof options.scale === "number" && Number.isFinite(options.scale)) {
        paramFloat = options.scale;
      } else if (TASK === "feature-extraction" || TASK === "sentence-similarity") {
        let sumSq = 0;
        for (let i = 0; i < arr.length; i += 1) sumSq += arr[i] * arr[i];
        paramFloat = sumSq > 0 ? 1 / Math.sqrt(sumSq) : 1;
      } else if (TASK === "text-classification" || TASK === "zero-shot-classification" || TASK === "zero-shot-image-classification" || TASK === "image-classification") {
        let maxVal = -Infinity;
        for (let i = 0; i < arr.length; i += 1) if (arr[i] > maxVal) maxVal = arr[i];
        paramFloat = Number.isFinite(maxVal) ? maxVal : 0;
      }

      const uniformBuf = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const uniformData = new ArrayBuffer(16);
      const uniformView = new DataView(uniformData);
      uniformView.setUint32(0, arr.length, true);
      uniformView.setFloat32(4, paramFloat, true);
      device.queue.writeBuffer(uniformBuf, 0, uniformData);

      const shaderModule = device.createShaderModule({ code });
      const info = await shaderModule.getCompilationInfo?.();
      const firstErr = info?.messages?.find((m) => m.type === "error");
      if (firstErr) {
        throw new Error("WGSL compilation error (line " + firstErr.lineNum + "): " + firstErr.message);
      }
      const pipeline = device.createComputePipeline({
        layout: "auto",
        compute: { module: shaderModule, entryPoint: "main" },
      });
      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: inputBuf } },
          { binding: 1, resource: { buffer: outputBuf } },
          { binding: 2, resource: { buffer: uniformBuf } },
        ],
      });

      const workgroups = Math.ceil(arr.length / 64);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(workgroups);
      pass.end();
      encoder.copyBufferToBuffer(outputBuf, 0, readBuf, 0, byteLength);
      device.queue.submit([encoder.finish()]);

      await readBuf.mapAsync(GPUMapMode.READ);
      const copy = new Float32Array(readBuf.getMappedRange().slice(0));
      readBuf.unmap();
      const latencyMs = Math.max(0.1, Number(((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0).toFixed(2)));
      return {
        output: Array.from(copy).map((v) => Number(v.toFixed(6))),
        workgroups,
        latencyMs,
        device: "webgpu",
        paramFloat: Number(paramFloat.toFixed(6)),
        wgslLines: code.split(/\\r?\\n/).length,
      };
    } finally {
      device.destroy?.();
    }
  }

  async function inspectOnnxGraph() {
    const metaRes = await fetch("https://huggingface.co/api/models/" + HF_ID, {
      headers: { accept: "application/json" },
    });
    if (!metaRes.ok) {
      throw new Error("Failed to fetch Hugging Face repo metadata (HTTP " + metaRes.status + ")");
    }
    const meta = await metaRes.json();
    const onnxFiles = (Array.isArray(meta?.siblings) ? meta.siblings : [])
      .map((s) => String(s?.rfilename || ""))
      .filter((f) => /\\.onnx$/i.test(f));
    if (!onnxFiles.length) {
      throw new Error("No .onnx files found in " + HF_ID + ". Choose an ONNX/Transformers.js repo or use HF Inference Router.");
    }
    const preferred =
      onnxFiles.find((f) => /model_quantized\\.onnx$/i.test(f)) ||
      onnxFiles.find((f) => /model_q4f16\\.onnx$/i.test(f)) ||
      onnxFiles.find((f) => /model\\.onnx$/i.test(f)) ||
      onnxFiles[0];
    const onnxUrl = "https://huggingface.co/" + HF_ID + "/resolve/main/" + preferred;

    const ort = await import(ORT_WEB_URL);
    const hasWebGpu = typeof navigator !== "undefined" && Boolean(navigator.gpu?.requestAdapter);
    const executionProviders = hasWebGpu ? ["webgpu", "wasm"] : ["wasm"];
    const adapter = hasWebGpu ? await navigator.gpu.requestAdapter().catch(() => null) : null;
    const adapterInfo = adapter?.info
      ? { vendor: adapter.info.vendor || "", architecture: adapter.info.architecture || "", device: adapter.info.device || "" }
      : null;

    const session = await ort.InferenceSession.create(onnxUrl, { executionProviders });
    try {
      return {
        modelId: HF_ID,
        onnxFile: preferred,
        onnxUrl,
        availableOnnxFiles: onnxFiles.slice(0, 12),
        inputNames: Array.from(session.inputNames || []),
        outputNames: Array.from(session.outputNames || []),
        executionProvider: executionProviders[0],
        adapterInfo,
      };
    } finally {
      await session.release?.();
    }
  }

  function normalizeTaskOutput(raw, arg1, arg2, elapsed, activeDevice) {
    if (TASK === "feature-extraction" || TASK === "sentence-similarity") {
      const vec = toFlatNumberArray(raw);
      return {
        vector: vec.map((v) => Number(v.toFixed(6))),
        dimensions: vec.length,
        modelId: HF_ID,
        device: activeDevice,
        latencyMs: elapsed,
      };
    }
    if (TASK === "automatic-speech-recognition") {
      return {
        text: typeof raw?.text === "string" ? raw.text : String(raw || ""),
        chunks: Array.isArray(raw?.chunks) ? raw.chunks : [],
        modelId: HF_ID,
        device: activeDevice,
        durationMs: elapsed,
      };
    }
    if (TASK === "text-to-speech") {
      const audio = raw?.audio ? toFlatNumberArray(raw.audio) : [];
      const sampleRate = Number(raw?.sampling_rate || raw?.sampleRate || 24000);
      return {
        voice: (arg2 && arg2.voice) || "default",
        sampleRate,
        sampleCount: audio.length,
        durationSeconds: sampleRate > 0 ? Number((audio.length / sampleRate).toFixed(3)) : 0,
        audio,
        modelId: HF_ID,
        device: activeDevice,
        latencyMs: elapsed,
      };
    }
    if (TASK === "object-detection" || TASK === "image-segmentation") {
      const detections = Array.isArray(raw) ? raw : Array.isArray(raw?.detections) ? raw.detections : [];
      return {
        detections,
        count: detections.length,
        modelId: HF_ID,
        device: activeDevice,
        latencyMs: elapsed,
      };
    }
    if (TASK === "text-classification" || TASK === "zero-shot-classification") {
      const rows = Array.isArray(raw) ? (Array.isArray(raw[0]) ? raw[0] : raw) : [];
      const top = rows[0] || { label: "unknown", score: 0 };
      return {
        label: String(top.label || "unknown"),
        score: Number(top.score || 0),
        scores: rows,
        modelId: HF_ID,
        device: activeDevice,
        latencyMs: elapsed,
      };
    }
    if (TASK === "translation") {
      const first = Array.isArray(raw) ? raw[0] : raw;
      return {
        translatedText: String(first?.translation_text || first?.generated_text || first || ""),
        sourceLanguage: (arg2 && arg2.srcLang) || "auto",
        targetLanguage: (arg2 && arg2.tgtLang) || "en",
        modelId: HF_ID,
        device: activeDevice,
        latencyMs: elapsed,
      };
    }
    if (TASK === "image-text-to-text" || TASK === "image-to-text" || TASK === "any-to-any") {
      const first = Array.isArray(raw) ? raw[0] : raw;
      const text = typeof first === "string"
        ? first
        : String(first?.generated_text || first?.text || first?.choices?.[0]?.message?.content || JSON.stringify(raw));
      return {
        text,
        prompt: String(arg2 || "Describe this image."),
        modelId: HF_ID,
        device: activeDevice,
        latencyMs: elapsed,
      };
    }
    if (TASK === "zero-shot-image-classification" || TASK === "image-classification") {
      const rows = Array.isArray(raw) ? raw : [];
      return {
        topLabel: String(rows[0]?.label || "unknown"),
        predictions: rows,
        modelId: HF_ID,
        device: activeDevice,
        latencyMs: elapsed,
      };
    }
    if (TASK === "depth-estimation") {
      const depth = raw?.depth || raw?.predicted_depth || raw;
      const width = Number(depth?.width || 0);
      const height = Number(depth?.height || 0);
      const vals = depth?.data ? toFlatNumberArray(depth.data) : [];
      let minDepth = 0;
      let maxDepth = 0;
      if (vals.length) {
        minDepth = Infinity;
        maxDepth = -Infinity;
        for (let i = 0; i < vals.length; i += 1) {
          if (vals[i] < minDepth) minDepth = vals[i];
          if (vals[i] > maxDepth) maxDepth = vals[i];
        }
      }
      return { width, height, minDepth, maxDepth, modelId: HF_ID, device: activeDevice, latencyMs: elapsed };
    }
    const first = Array.isArray(raw) ? raw[0] : raw;
    let output = "";
    if (typeof first === "string") output = first;
    else if (first?.choices?.[0]?.message?.content) output = String(first.choices[0].message.content);
    else if (typeof first?.generated_text === "string") output = first.generated_text;
    else if (Array.isArray(first?.generated_text)) {
      const last = first.generated_text[first.generated_text.length - 1];
      output = typeof last === "string" ? last : String(last?.content || JSON.stringify(last));
    } else if (first?.summary_text) output = String(first.summary_text);
    else output = JSON.stringify(raw);
    const tokensGenerated = Math.max(1, output.trim().split(/\\s+/).filter(Boolean).length);
    return {
      output,
      tokensGenerated,
      tokensPerSecond: elapsed > 0 ? Number(((tokensGenerated / elapsed) * 1000).toFixed(2)) : 0,
      modelId: HF_ID,
      device: activeDevice,
      latencyMs: elapsed,
    };
  }

  async function runInference(arg1, arg2, opts = {}) {
    assertNotAborted(opts);
    const t0 = typeof performance !== "undefined" && performance?.now ? performance.now() : Date.now();

    if (RUNTIME_MODE === "hf-inference") {
      const params = { ...(arg2 && typeof arg2 === "object" && !Array.isArray(arg2) ? arg2 : {}) };
      delete params.signal;
      if (TASK === "zero-shot-image-classification" && Array.isArray(arg2)) {
        params.candidate_labels = arg2;
      }
      if (TASK === "translation") {
        if (params.srcLang) { params.src_lang = params.srcLang; delete params.srcLang; }
        if (params.tgtLang) { params.tgt_lang = params.tgtLang; delete params.tgtLang; }
      }
      const res = await fetch("/api/hf-models/infer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ modelId: HF_ID, task: TASK, inputs: arg1, parameters: params }),
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
      const data = await res.json().catch(() => ({ ok: false, error: "Invalid JSON response" }));
      if (!res.ok || !data.ok) {
        const err = new Error(data.error || "HF Inference Router returned HTTP " + res.status);
        err.code = data.code || "HfInferenceError";
        throw err;
      }
      const elapsed = Math.max(1, Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0));
      return normalizeTaskOutput(data.raw, arg1, arg2, elapsed, "hf-inference");
    }

    const pipe = await ensureTransformersPipeline(opts);
    let raw;
    if (TASK === "feature-extraction" || TASK === "sentence-similarity") {
      raw = await pipe(arg1, { pooling: "mean", normalize: RUNTIME_MODE !== "webgpu-kernel" });
    } else if (TASK === "zero-shot-image-classification") {
      raw = await pipe(arg1, arg2);
    } else if (TASK === "image-text-to-text" || TASK === "image-to-text" || TASK === "any-to-any") {
      raw = await pipe(arg1, arg2 || "Describe this image.");
    } else if (TASK === "text-generation") {
      const genOpts = { max_new_tokens: 128, ...(arg2 && typeof arg2 === "object" ? arg2 : {}) };
      raw = await pipe(arg1, genOpts);
    } else if (TASK === "translation") {
      const trOpts = {};
      if (arg2?.srcLang) trOpts.src_lang = arg2.srcLang;
      if (arg2?.tgtLang) trOpts.tgt_lang = arg2.tgtLang;
      raw = await pipe(arg1, Object.keys(trOpts).length ? trOpts : undefined);
    } else {
      raw = await pipe(arg1, arg2 && typeof arg2 === "object" ? arg2 : undefined);
    }

    let elapsed = Math.max(1, Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0));
    let normalized = normalizeTaskOutput(raw, arg1, arg2, elapsed, loadedDevice);

    if (RUNTIME_MODE === "webgpu-kernel" && (TASK === "feature-extraction" || TASK === "sentence-similarity") && normalized.vector?.length) {
      if (typeof navigator !== "undefined" && navigator.gpu?.requestAdapter) {
        const kOut = await runWebGpuKernel(opts.wgslCode || DEFAULT_WGSL_KERNEL, normalized.vector, opts);
        normalized = {
          ...normalized,
          vector: kOut.output,
          device: "webgpu-kernel",
          kernel: { workgroups: kOut.workgroups, latencyMs: kOut.latencyMs, wgslLines: kOut.wgslLines },
        };
      }
    }
    return normalized;
  }

  const primaryMethod = ${JSON.stringify(contractSpec.sampleMethod)};

  const api = {
    get modelId() { return HF_ID; },
    get task() { return TASK; },
    get runtimeMode() { return RUNTIME_MODE; },
    get status() { return currentStatus; },
    ${runtimeMode === "webgpu-kernel" ? "get defaultWgslKernel() { return DEFAULT_WGSL_KERNEL; }," : ""}
    addEventListener(type, listener, opts) { et.addEventListener(type, listener, opts); },
    removeEventListener(type, listener, opts) { et.removeEventListener(type, listener, opts); },
    dispatchEvent(ev) { return et.dispatchEvent(ev); },
    async availability(options = {}) {
      assertNotAborted(options);
      if (RUNTIME_MODE === "hf-inference") return "available";
      return currentStatus;
    },
    async capabilities() {
      const dev = await detectRealBackend();
      return {
        modelId: HF_ID,
        task: TASK,
        runtimeMode: RUNTIME_MODE,
        preferredBackend: PREFERRED_BACKEND,
        activeDevice: dev,
        dtype: DEFAULT_DTYPE,
        webgpuSupported: typeof navigator !== "undefined" && Boolean(navigator.gpu?.requestAdapter),
        specHash: ${JSON.stringify(specHash)},
      };
    },
    async create(options = {}) {
      assertNotAborted(options);
      if (RUNTIME_MODE !== "hf-inference") {
        await ensureTransformersPipeline(options);
      }
      let destroyed = false;
      const session = {
        get modelId() { return HF_ID; },
        get destroyed() { return destroyed; },
        async measureFootprint() {
          if (typeof performance !== "undefined" && typeof performance.measureUserAgentSpecificMemory === "function" && globalThis.crossOriginIsolated) {
            return await performance.measureUserAgentSpecificMemory();
          }
          return { bytes: ${Number(modelMeta.sizeMB || 100) * 1024 * 1024}, estimateOnly: true };
        },
        destroy() {
          destroyed = true;
          et.dispatchEvent(new CustomEvent("change", { detail: { destroyed: true, hfId: HF_ID } }));
        },
      };
      session[primaryMethod] = async (a, b) => {
        if (destroyed) throw new Error("Session has been destroyed");
        return await api[primaryMethod](a, b);
      };
      if (typeof api.cosineSimilarity === "function") {
        session.cosineSimilarity = api.cosineSimilarity;
      }
      return session;
    },
  };

  api[primaryMethod] = async (a, b) => {
    const opts = (b && typeof b === "object" && !Array.isArray(b)) ? b : {};
    return await runInference(a, b, opts);
  };
  if (${JSON.stringify(contract.methods.some((m) => m.name === "cosineSimilarity"))}) {
    api.cosineSimilarity = cosineSimilarity;
  }
  ${runtimeMode === "webgpu-kernel" ? "api.inspectOnnxGraph = inspectOnnxGraph;\n  api.runKernel = runWebGpuKernel;" : ""}

  const segments = MOUNT_PATH.split(".");
  let root = segments[0] === "window" ? globalThis : navigator;
  for (let i = 1; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (!root[seg] || typeof root[seg] !== "object") {
      Object.defineProperty(root, seg, { value: {}, configurable: true, enumerable: true, writable: true });
    }
    root = root[seg];
  }
  const leaf = segments[segments.length - 1];
  Object.defineProperty(root, leaf, { value: api, configurable: true, enumerable: true, writable: true });
})();`;
}

export async function designWebApiForHfModel({
  modelMeta,
  runtimeMode = "transformers-js",
  customGoal = "",
  mountOverride = "",
  llmOptions = {},
  env = process.env,
} = {}) {
  if (!modelMeta || typeof modelMeta !== "object" || !modelMeta.hfId) {
    throw makeCodedError(TypeError, "InvalidModelMeta", "designWebApiForHfModel requires inspected model metadata with hfId");
  }
  const cleanMode = HF_RUNTIME_MODES.includes(runtimeMode) ? runtimeMode : "transformers-js";
  const contractSpec = taskContractSpec(modelMeta.task);
  const mount = String(mountOverride || "").trim() || modelMeta.suggestedMount || contractSpec.defaultMount;
  const slug = String(modelMeta.slug || modelMeta.hfId.split("/")[1] || "hf-model")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "hf-model-api";
  const title = `${modelMeta.name} (${modelMeta.task})`;

  let idl = buildHfWebIdl({ modelMeta, mount, runtimeMode: cleanMode, contractSpec });
  let notes = [
    `WebIDL capability interface backed by Hugging Face model '${modelMeta.hfId}' (task=${modelMeta.task}, preferredBackend=${modelMeta.backend}, dtype=${modelMeta.dtype}).`,
    cleanMode === "webgpu-kernel"
      ? `Runtime mode 'webgpu-kernel' loads real ONNX weights via onnxruntime-web / Transformers.js and exposes editable WGSL compute shaders via runKernel() and inspectOnnxGraph().`
      : cleanMode === "hf-inference"
        ? `Runtime mode 'hf-inference' calls Hugging Face Inference Router directly through /api/hf-models/infer (uses server HF_TOKEN when configured).`
        : `Runtime mode 'transformers-js' loads real ONNX weights directly in Chrome via @huggingface/transformers@3.7.5 (WebGPU when adapter available, WASM fallback).`,
    customGoal ? `Custom goal: ${String(customGoal).trim()}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  let sampleTest = [
    `const avail = await ${mount}.availability();`,
    `const caps = await ${mount}.capabilities();`,
    `const out = await ${mount}.${contractSpec.sampleMethod}(${contractSpec.sampleArgs});`,
    `console.log("Availability:", avail, caps);`,
    `console.log("Result:", out);`,
    "return out;",
  ].join("\n");

  const providerInfo = resolveProvider(env, llmOptions);
  if (customGoal && String(customGoal).trim() && providerInfo.provider !== "mock") {
    try {
      const { createModelInstance, stripCodeFences } = await import("./llm-bridge.js");
      const model = createModelInstance(providerInfo, env);
      const raw = await streamModelText({
        model,
        instructions: [
          "Return ONLY a JSON object with keys: idl, notes, sampleTest.",
          `Target mount: ${mount}`,
          `Keep standard lifecycle methods (availability, capabilities, create) and '${contractSpec.sampleMethod}'.`,
        ].join("\n"),
        messages: [
          {
            role: "user",
            content: `Refine WebIDL + sampleTest for Hugging Face model ${modelMeta.hfId} (${modelMeta.task}). Goal: ${customGoal}\n\nBase WebIDL:\n${idl}`,
          },
        ],
      });
      const parsed = JSON.parse(stripCodeFences(raw));
      if (parsed && typeof parsed.idl === "string" && parsed.idl.includes("interface ")) {
        idl = parsed.idl.trim();
        if (typeof parsed.notes === "string" && parsed.notes.trim()) notes = parsed.notes.trim();
        if (typeof parsed.sampleTest === "string" && parsed.sampleTest.trim()) sampleTest = parsed.sampleTest.trim();
      }
    } catch {
      // Fall back cleanly to deterministic WebIDL contract above
    }
  }

  const shimCode = buildHfBrowserShim({
    modelMeta,
    mount,
    runtimeMode: cleanMode,
    contractSpec,
    idl,
  });

  return {
    model: modelMeta,
    design: {
      slug,
      title,
      mount,
      transport: "pure-js",
      runtimeMode: cleanMode,
      hfId: modelMeta.hfId,
      task: modelMeta.task,
      idl,
      notes,
      sampleTest,
      shimCode,
      defaultWgslKernel: cleanMode === "webgpu-kernel" ? defaultWgslKernelForTask(modelMeta.task) : null,
    },
  };
}
