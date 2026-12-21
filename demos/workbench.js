import { installTelemetryObserver } from "/telemetry-observer.js";
import {
  EAGER_SYNTH_PAGES,
  NAV_GROUPS,
  PAGE_FLOW_META,
  normalizePath,
  resolveRoute,
} from "/workbench-nav.js";

export { NAV_GROUPS, normalizePath, resolveRoute };

const SVG_NS = "http://www.w3.org/2000/svg";
const THEME_STORAGE_KEY = "wb-theme";
const SIDEBAR_STORAGE_KEY = "wb-sidebar-collapsed";
const NAV_GROUPS_STORAGE_KEY = "wb-nav-groups";

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null) continue;
    if (k === "className") node.className = v;
    else if (k === "checked") node.checked = Boolean(v);
    else if (k === "hidden") node.hidden = Boolean(v);
    else if (k === "disabled") node.disabled = Boolean(v);
    else if (k.startsWith("aria-") || k.startsWith("data-") || k === "role") {
      node.setAttribute(k, String(v));
    } else if (k in node) {
      node[k] = v;
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    node.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}

const SUPPORTS_BASE_SELECT =
  typeof CSS !== "undefined" &&
  typeof CSS.supports === "function" &&
  CSS.supports("appearance", "base-select");

const SUPPORTS_POPOVER =
  typeof HTMLElement !== "undefined" && "popover" in HTMLElement.prototype;

function makeSelectTrigger() {
  return el("button", { type: "button" }, el("selectedcontent", {}));
}

function makeRichSelectOption({ value, title, desc = "", badge = "", badgeKind = "", mono = false }) {
  const ariaLabel = [title, badge, desc].filter(Boolean).join(" — ");
  const mainNodes = [el("span", { className: mono ? "wb-opt-title wb-opt-mono" : "wb-opt-title" }, title)];
  if (badge) {
    const cls = badgeKind === "ok"
      ? "wb-opt-tag wb-opt-tag-ok"
      : badgeKind === "warn"
        ? "wb-opt-tag wb-opt-tag-warn"
        : "wb-opt-tag";
    mainNodes.push(el("span", { className: cls }, badge));
  }
  const bodyNodes = [el("span", { className: "wb-opt-main" }, ...mainNodes)];
  if (desc) {
    bodyNodes.push(
      el("span", { className: "wb-opt-sep", "aria-hidden": "true" }, " — "),
      el("span", { className: "wb-opt-desc" }, desc),
    );
  }
  return el("option", { value, "aria-label": ariaLabel }, el("span", { className: "wb-opt-body" }, ...bodyNodes));
}

function svgIcon(paths, { viewBox = "0 0 20 20", size = 15, strokeWidth = 1.75 } = {}) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", String(strokeWidth));
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of Array.isArray(paths) ? paths : [paths]) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

const ICONS = {
  brand: ["M4 6h12", "M4 10h8", "M4 14h10", "M15 11l2 2-2 2"],
  menu: ["M3 5h14", "M3 10h14", "M3 15h14"],
  close: ["M5 5l10 10", "M15 5L5 15"],
  chevron: ["M6 8l4 4 4-4"],
};

const STAGE_TO_STEP = {
  parse: 0,
  "cache-check": 1,
  "cache-hit": 1,
  plan: 1,
  "llm-connect": 2,
  reasoning: 2,
  streaming: 2,
  verify: 3,
  install: 4,
  complete: 4,
  refused: 4,
  error: 3,
};

const STEP_LABELS = [
  "1. Parse / Intercept",
  "2. Cache / Plan",
  "3. Stream LLM",
  "4. Verify (node:vm)",
  "5. Install / Bind",
];

const MICRO_STEP_LABELS = ["1.Parse", "2.Plan", "3.Stream", "4.Verify", "5.Mount"];

const DEFAULT_PIPELINE = {
  steps: STEP_LABELS,
  microSteps: MICRO_STEP_LABELS,
  stageToStep: STAGE_TO_STEP,
  codeLabel: "Generated JavaScript",
  doneVerb: "verified & mounted",
};

const JOB_PIPELINES = {
  "idl-draft": {
    steps: ["1. Analyze Prompt", "2. Draft WebIDL", "3. Validate Contract"],
    microSteps: ["1.Prompt", "2.Draft", "3.Valid"],
    stageToStep: {
      parse: 0,
      plan: 0,
      "cache-check": 0,
      "llm-connect": 1,
      reasoning: 1,
      streaming: 1,
      verify: 2,
      install: 2,
      complete: 2,
      refused: 2,
      error: 1,
    },
    codeLabel: "Drafted WebIDL JSON",
    doneVerb: "drafted",
  },
  "host-transport": {
    steps: ["1. Context", "2. Synthesize", "3. Static Audit", "4. Verify 3-OS", "5. Save Draft"],
    microSteps: ["1.Ctx", "2.Synth", "3.Audit", "4.3-OS", "5.Saved"],
    stageToStep: {
      parse: 0,
      plan: 0,
      "llm-connect": 1,
      reasoning: 1,
      streaming: 1,
      audit: 2,
      verify: 3,
      install: 4,
      complete: 4,
      refused: 4,
      error: 3,
    },
    codeLabel: "Synthesized Host Transport JS",
    doneVerb: "verified (awaiting approval)",
  },
  "suite-formats": {
    steps: ["1. Contract", "2. Generate Formats", "3. Validate"],
    microSteps: ["1.Spec", "2.Formats", "3.Done"],
    stageToStep: {
      parse: 0,
      plan: 0,
      "llm-connect": 1,
      reasoning: 1,
      streaming: 1,
      verify: 2,
      install: 2,
      complete: 2,
      refused: 2,
      error: 1,
    },
    codeLabel: "Generated Spec Formats JSON",
    doneVerb: "formats generated",
  },
};

function getJobPipeline(job) {
  return (job?.kind && JOB_PIPELINES[job.kind]) || DEFAULT_PIPELINE;
}

function getStepPillClass(baseClass, { job, running, idx, activeIdx }) {
  if (!job) return baseClass;
  if (job.status === "error" && idx === activeIdx) return `${baseClass} is-error`;
  if (job.status === "error") return idx < activeIdx ? `${baseClass} is-done` : baseClass;
  if (running && idx === activeIdx) return `${baseClass} is-active`;
  if (running ? idx < activeIdx : idx <= activeIdx) return `${baseClass} is-done`;
  return baseClass;
}

function fmtElapsed(ms) {
  return `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(1)}s`;
}

function fmtTime(ts) {
  try {
    return new Date(ts || Date.now()).toISOString().slice(11, 19);
  } catch {
    return "--:--:--";
  }
}

function readStoredTheme() {
  try {
    const val = localStorage.getItem(THEME_STORAGE_KEY);
    if (val === "light" || val === "dark" || val === "auto") return val;
  } catch {}
  return "auto";
}

function applyThemeMode(mode) {
  const next = mode === "light" || mode === "dark" ? mode : "auto";
  if (next === "auto") {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = next;
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {}
  window.dispatchEvent(new CustomEvent("wb-theme-change", { detail: { mode: next } }));
  return next;
}

applyThemeMode(readStoredTheme());

function readStoredSidebarCollapsed() {
  try {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function applySidebarCollapsed(collapsed) {
  const next = Boolean(collapsed);
  if (next) {
    document.documentElement.dataset.sidebar = "collapsed";
  } else {
    delete document.documentElement.dataset.sidebar;
  }
  try {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "1" : "0");
  } catch {}
  return next;
}

applySidebarCollapsed(readStoredSidebarCollapsed());

function navGroupKey(heading) {
  return String(heading || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function readStoredNavGroups() {
  try {
    const raw = localStorage.getItem(NAV_GROUPS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeStoredNavGroup(groupKey, isOpen) {
  if (!groupKey) return;
  try {
    const next = readStoredNavGroups();
    next[groupKey] = Boolean(isOpen);
    localStorage.setItem(NAV_GROUPS_STORAGE_KEY, JSON.stringify(next));
  } catch {}
}

const mediaDark = typeof window !== "undefined" && window.matchMedia
  ? window.matchMedia("(prefers-color-scheme: dark)")
  : null;
if (mediaDark && typeof mediaDark.addEventListener === "function") {
  mediaDark.addEventListener("change", () => {
    if (readStoredTheme() === "auto") {
      window.dispatchEvent(new CustomEvent("wb-theme-change", { detail: { mode: "auto" } }));
    }
  });
}

let workbenchInstance = null;

function createLiveStreamView({ compact = false, includeRpcTimeline = false } = {}) {
  const hud = el("section", { className: "activity-hud", "data-spec-activity-hud": "true" });

  const statusBadge = el("span", { className: "badge" }, "Live Stream: connecting...");
  const jobTitle = el("span", { className: "muted" }, "Idle");
  const timerBadge = el("span", { className: "badge wb-timer-badge", hidden: true }, "0.0s");
  const statsBadge = el("span", { className: "badge", hidden: true }, "");

  const headRow = el("div", { className: "activity-hud-head" },
    compact ? null : el("strong", {}, "Runtime Activity"),
    statusBadge,
    timerBadge,
    statsBadge,
  );
  const titleLine = el("div", { className: "muted wb-hud-title" }, jobTitle);
  const consentBanner = el("div", { className: "consent-banner", hidden: true });
  const stepsRow = el("div", { className: "pipeline-steps" });
  const stepMessage = el("p", { className: "muted wb-hud-msg" }, "Waiting for Interceptium synthesis, Proxy traps, or window.api.* calls...");
  const planBanner = el("div", { className: "wb-plan-box" }, "Binding Plan: waiting for call...");

  const reasoningSummary = el("summary", {}, "Reasoning Trace");
  const reasoningStrip = el("div", { className: "reasoning-strip" });
  const reasoningBox = el("details", { className: "wb-reasoning-box", hidden: true }, reasoningSummary, reasoningStrip);

  const streamLabel = el("strong", {}, "Generated JavaScript");
  const streamCount = el("span", { className: "muted" }, "");
  const copyCodeBtn = el("button", { type: "button", className: "wb-btn-sm" }, "Copy");
  const streamHeader = el("div", { className: "wb-stream-header" },
    el("span", {}, streamLabel, " ", streamCount),
    copyCodeBtn,
  );
  const streamPane = el("pre", { className: "stream-pane" }, "// Waiting for synthesis stream...");
  const verifyList = el("ul", { className: "wb-verify-list", hidden: true });
  const recentFeed = el("div", { className: "activity-feed", hidden: true });

  let rpcSection = null;
  let rpcLogEl = null;
  if (includeRpcTimeline) {
    rpcLogEl = el("div", { className: "wb-rpc-log" });
    rpcSection = el(
      "div",
      { className: "wb-rpc-section" },
      el("strong", {}, "Host RPC & Consent Log"),
      rpcLogEl,
    );
  }

  hud.replaceChildren(
    headRow,
    titleLine,
    stepsRow,
    stepMessage,
    planBanner,
    streamHeader,
    streamPane,
    rpcSection,
    verifyList,
    recentFeed,
    reasoningBox,
    consentBanner,
  );

  copyCodeBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(streamPane.textContent || "");
      copyCodeBtn.textContent = "Copied";
      setTimeout(() => { copyCodeBtn.textContent = "Copy"; }, 1200);
    } catch {}
  });

  function renderRpcLog(state) {
    if (!rpcLogEl) return;
    const events = state.rpcEvents || [];
    if (!events.length) {
      rpcLogEl.replaceChildren(el("div", { className: "muted" }, "No host RPC or consent events recorded yet."));
      return;
    }
    rpcLogEl.replaceChildren(
      ...events.slice(0, 20).map((evt) => {
        const kind = evt.kind || "event";
        const isErr = kind.includes("error") || kind.includes("denied") || kind.includes("revoked");
        const isOk = kind.includes("granted") || kind === "rpc-call" || kind === "subscribe";
        const badgeCls = isErr ? "badge err" : isOk ? "badge ok" : "badge warn";
        const detail = [
          evt.transport || "",
          evt.method ? `.${evt.method}()` : "",
          evt.error ? `error=${evt.error}` : "",
          evt.ms !== undefined ? `${evt.ms}ms` : "",
        ].filter(Boolean).join(" ");
        return el(
          "div",
          { className: "wb-rpc-row" },
          el("span", { className: "wb-rpc-ts" }, fmtTime(evt.ts)),
          el("span", { className: badgeCls }, kind),
          el("span", {}, detail || evt.origin || ""),
        );
      }),
    );
  }

  function render(state, onSelectJob) {
    const job = state.currentJob();
    const running = job?.status === "running";
    hud.classList.toggle("is-active", Boolean(running));

    if (state.pendingConsents.length) {
      const first = state.pendingConsents[0];
      consentBanner.hidden = false;
      consentBanner.textContent = `Host consent required: Allow ${first.origin} to use '${first.transport}'? Approve in the browser banner above or answer [y/N] in the CLI terminal.`;
    } else {
      consentBanner.hidden = true;
    }

    renderRpcLog(state);

    if (!job) {
      statusBadge.textContent = state.connected ? "Live Stream: connected" : "Live Stream: connecting...";
      statusBadge.className = state.connected ? "badge ok" : "badge";
      jobTitle.textContent = "Idle — trigger a demo or window.api.* call";
      titleLine.title = jobTitle.textContent;
      timerBadge.hidden = true;
      statsBadge.hidden = true;
      stepsRow.replaceChildren(
        ...STEP_LABELS.map((label) => el("span", { className: "step-pill" }, label)),
      );
      stepMessage.textContent = "Waiting for Interceptium synthesis, Proxy traps, or window.api.* calls...";
      planBanner.textContent = "Binding Plan: waiting for capability call or build...";
      reasoningBox.hidden = true;
      streamHeader.hidden = false;
      streamLabel.textContent = "Generated JavaScript";
      streamCount.textContent = "";
      streamPane.hidden = false;
      streamPane.textContent = "// Waiting for synthesis stream...";
      verifyList.hidden = true;
      recentFeed.hidden = true;
      return;
    }

    if (running) {
      statusBadge.textContent = `Stage: ${job.stage}`;
      statusBadge.className = "badge warn";
      timerBadge.textContent = fmtElapsed(Date.now() - (job.startedAt || Date.now()));
    } else if (job.status === "error") {
      statusBadge.textContent = "Failed";
      statusBadge.className = "badge err";
      timerBadge.textContent = fmtElapsed(job.durationMs);
    } else if (job.status === "refused") {
      statusBadge.textContent = "Refused (Safe Boundary)";
      statusBadge.className = "badge warn";
      timerBadge.textContent = fmtElapsed(job.durationMs);
    } else {
      statusBadge.textContent = job.cached ? "Cached Ready" : "Ready";
      statusBadge.className = "badge ok";
      timerBadge.textContent = fmtElapsed(job.durationMs);
    }

    const apiNote = job.googleApi ? ` (${job.googleApi})` : "";
    jobTitle.textContent = `${job.mount || job.kind} <- ${job.provider}/${job.model}${apiNote}`;
    titleLine.title = jobTitle.textContent;
    timerBadge.hidden = false;

    const lineCount = job.code ? job.code.split(/\r?\n/).length : 0;
    if (job.codeChars > 0 || job.reasoningChars > 0) {
      const parts = [];
      if (job.reasoningChars > 0) parts.push(`reason ${job.reasoningChars}ch`);
      if (job.codeChars > 0) parts.push(`code ${job.codeChars}ch / ${lineCount}L`);
      if (job.attempt > 1) parts.push(`attempt ${job.attempt}/${job.maxAttempts || 3}`);
      statsBadge.textContent = parts.join(" · ");
      statsBadge.hidden = false;
    } else {
      statsBadge.hidden = true;
    }

    const pipeline = getJobPipeline(job);
    const activeIdx = pipeline.stageToStep[job.stage] ?? 0;
    stepsRow.replaceChildren(
      ...pipeline.steps.map((label, idx) =>
        el("span", { className: getStepPillClass("step-pill", { job, running, idx, activeIdx }) }, label),
      ),
    );

    stepMessage.textContent = job.message || "Ready.";

    if (job.plan) {
      const transports = job.plan.matchedTransports?.length ? job.plan.matchedTransports.join(" + ") : job.plan.status;
      const rationale = job.plan.rationale ? ` — ${job.plan.rationale}` : "";
      planBanner.textContent = `Binding Plan: [${transports}]${rationale}`;
    } else if (running) {
      if (job.kind === "idl-draft") {
        planBanner.textContent = `Target Transport Hint: ${job.transport || "auto"}`;
      } else if (job.kind === "host-transport") {
        planBanner.textContent = `Host Transport: synthesizing ${job.mount || job.transport || "bridge"}...`;
      } else if (job.kind === "suite-formats") {
        planBanner.textContent = "Spec Formats: generating variants...";
      } else {
        planBanner.textContent = "Binding Plan: planning transports...";
      }
    } else {
      planBanner.textContent = `Transport: ${job.transport || "auto"}`;
    }

    if (job.reasoningChars > 0) {
      reasoningBox.hidden = false;
      reasoningSummary.textContent = `Model Reasoning (${job.reasoningChars} chars)`;
      reasoningStrip.textContent = job.reasoningTail || "...";
      reasoningStrip.scrollTop = reasoningStrip.scrollHeight;
    } else {
      reasoningBox.hidden = true;
    }

    streamHeader.hidden = false;
    streamLabel.textContent = running ? `Streaming ${pipeline.codeLabel}` : pipeline.codeLabel;
    streamPane.hidden = false;
    if (job.code) {
      streamCount.textContent = `(${lineCount} lines, ${job.codeChars} chars)`;
      streamPane.textContent = job.code;
      if (running) streamPane.scrollTop = streamPane.scrollHeight;
    } else {
      streamCount.textContent = "";
      streamPane.textContent = running ? "// Streaming generated JavaScript..." : "// Waiting for synthesis stream...";
    }

    if (job.verification?.assertions?.length) {
      verifyList.hidden = false;
      verifyList.replaceChildren(
        ...job.verification.assertions.map((a) =>
          el(
            "li",
            { className: a.ok ? "wb-verify-pass" : "wb-verify-fail" },
            `${a.ok ? "[PASS]" : "[FAIL]"} ${a.name}${a.error ? `: ${a.error}` : ""}`,
          ),
        ),
      );
    } else {
      verifyList.hidden = true;
    }

    if (state.jobOrder.length > 1) {
      recentFeed.hidden = false;
      recentFeed.replaceChildren(
        el("span", { className: "muted" }, "Recent:"),
        ...state.jobOrder.slice(0, 6).map((id) => {
          const item = state.jobsById.get(id);
          const btn = el(
            "button",
            {
              type: "button",
              className: `activity-chip${job.jobId === id ? " active" : ""}`,
            },
            `${item?.mount || item?.kind || id} (${item?.cached ? "cached" : item?.status})`,
          );
          btn.addEventListener("click", () => onSelectJob(id));
          return btn;
        }),
      );
    } else {
      recentFeed.hidden = true;
    }
  }

  function updateTimer(job) {
    if (job?.status === "running" && job.startedAt) {
      timerBadge.textContent = fmtElapsed(Date.now() - job.startedAt);
    }
  }

  return { root: hud, render, updateTimer };
}

export function mountWorkbench(options = {}) {
  if (workbenchInstance) {
    if (options.loadingHudContainer) {
      workbenchInstance.mountExternalHud(options.loadingHudContainer, options.onStreamConnected);
    }
    if (options.provenanceSelector) {
      workbenchInstance.renderProvenanceStrip(options.provenanceSelector);
    }
    return workbenchInstance;
  }

  const sidebarEl = document.getElementById("wb-sidebar");
  const topbarEl = document.getElementById("wb-topbar");
  const inspectorEl = document.getElementById("wb-inspector");
  const bodyWrapEl = document.querySelector(".wb-body");
  const stageEl = document.querySelector(".wb-stage");
  const mainEl = document.querySelector("main.wb-main");
  if (!sidebarEl || !topbarEl || !inspectorEl) {
    return null;
  }

  const ssrModelLabel = topbarEl.dataset.ssrModel || "";
  const ssrModelTone = topbarEl.dataset.ssrModelTone || "";
  const ssrPermAuto = topbarEl.dataset.ssrPermAuto === "true";
  const ssrDiagTotal = Math.max(0, Number(topbarEl.dataset.ssrDiagTotal || 0));
  const ssrHydrated = Boolean(ssrModelLabel);

  const rawPage = normalizePath(options.activePage || document.body.dataset.page || location.pathname);
  const isLoadingPage = Boolean(options.loadingTarget) || rawPage === "/loading.html";
  const effectivePath = options.loadingTarget ? normalizePath(options.loadingTarget) : rawPage;
  const activeRoute = resolveRoute(effectivePath);

  let scrimEl = document.querySelector(".wb-scrim");
  if (!scrimEl) {
    scrimEl = el("div", { className: "wb-scrim", hidden: true });
    document.body.append(scrimEl);
  }

  let sidebarOpen = false;
  let sidebarCollapsed = readStoredSidebarCollapsed();
  let inspectorOpen = false;
  let activeInspectorTab = "stream";
  let modelPopoverOpen = false;
  let permPopoverOpen = false;
  let navigatingLabel = "";

  const isMobileViewport = () => window.innerWidth <= 959;

  function syncScrim() {
    const narrowInspector = inspectorOpen && window.innerWidth < 1280;
    scrimEl.hidden = !(sidebarOpen || narrowInspector);
  }

  function syncSidebarAria() {
    const mobile = isMobileViewport();
    const expanded = mobile ? sidebarOpen : !sidebarCollapsed;
    menuBtn.setAttribute("aria-expanded", String(expanded));
    menuBtn.classList.toggle("is-collapsed", !mobile && sidebarCollapsed);
    sidebarEl.inert = !mobile && sidebarCollapsed;
  }

  function setSidebarOpen(open) {
    sidebarOpen = Boolean(open);
    sidebarEl.classList.toggle("is-open", sidebarOpen);
    syncSidebarAria();
    syncScrim();
  }

  function setSidebarCollapsed(collapsed) {
    sidebarCollapsed = applySidebarCollapsed(collapsed);
    syncSidebarAria();
    return sidebarCollapsed;
  }

  // =========================================================================
  // 1. Sidebar Navigation
  // =========================================================================

  const brandLink = el(
    "a",
    { href: "/", className: "wb-brand", "data-wb-nav": "true" },
    el(
      "span",
      { className: "wb-brand-title" },
      el("span", { className: "wb-brand-mark" }, svgIcon(ICONS.brand, { size: 14, strokeWidth: 2 })),
      "spec-runtime",
    ),
    el("span", { className: "wb-brand-sub" }, "CDP Capability Workbench"),
  );

  const navEl = el("nav", { className: "wb-nav", "aria-label": "Workbench routes" });
  const sidebarLinkIndex = [];
  const storedNavGroups = readStoredNavGroups();

  for (const grp of NAV_GROUPS) {
    const groupContainsActive = grp.items.some(
      (item) =>
        normalizePath(item.href) === effectivePath ||
        Boolean(item.variants?.some((v) => normalizePath(v.href) === effectivePath)),
    );

    const itemsWrap = grp.collapsible
      ? el("div", { className: "wb-nav-details-body" })
      : el("div", { className: "wb-nav-group" }, el("div", { className: "wb-nav-heading" }, grp.heading));

    for (const item of grp.items) {
      const itemHref = normalizePath(item.href);
      const activeVariant = item.variants
        ? item.variants.find((v) => normalizePath(v.href) === effectivePath)
        : null;
      const isItemExact = itemHref === effectivePath;
      const isGroupActive = Boolean(activeVariant) || isItemExact;

      const pillText = activeVariant ? activeVariant.label : (item.badge || null);
      const linkProps = {
        href: item.href,
        className: `wb-nav-link${isGroupActive ? " is-active" : ""}${isLoadingPage && isGroupActive ? " is-navigating" : ""}`,
        "data-wb-nav": "true",
        "data-route-id": item.id,
        "data-route-href": itemHref,
      };
      if (isItemExact) {
        linkProps["aria-current"] = "page";
      }
      if (isLoadingPage && isGroupActive) {
        linkProps["aria-busy"] = "true";
      }

      const mainLink = el(
        "a",
        linkProps,
        el("span", { className: "wb-nav-label" }, item.label),
        pillText ? el("span", { className: "wb-nav-pill" }, pillText) : null,
      );
      sidebarLinkIndex.push({ link: mainLink, href: itemHref, item, variant: item.variants?.[0] || null, isParent: true });

      const itemWrap = el("div", { className: "wb-nav-item" }, mainLink);

      if (item.variants && item.variants.length > 1) {
        const subList = el("div", { className: "wb-nav-sublist" });
        for (const v of item.variants) {
          const vHref = normalizePath(v.href);
          const isVExact = vHref === effectivePath;
          const subProps = {
            href: v.href,
            className: `wb-nav-sublink${isVExact ? " is-active" : ""}${isLoadingPage && isVExact ? " is-navigating" : ""}`,
            "data-wb-nav": "true",
            "data-parent-id": item.id,
            "data-route-href": vHref,
          };
          if (isVExact && !isItemExact) {
            subProps["aria-current"] = "page";
          }
          if (isLoadingPage && isVExact) {
            subProps["aria-busy"] = "true";
          }
          const subLink = el("a", subProps, v.label);
          sidebarLinkIndex.push({ link: subLink, href: vHref, item, variant: v, isParent: false });
          subList.append(subLink);
        }
        itemWrap.append(subList);
      }

      itemsWrap.append(itemWrap);
    }

    if (grp.collapsible) {
      const groupKey = navGroupKey(grp.heading);
      const initialOpen = groupContainsActive || storedNavGroups[groupKey] !== false;
      const detailsProps = {
        className: "wb-nav-details",
        "data-nav-group": groupKey,
      };
      if (groupContainsActive) detailsProps["data-nav-active"] = "true";
      const details = el("details", detailsProps, el("summary", {}, grp.heading), itemsWrap);
      if (initialOpen) details.open = true;
      let lastCommittedOpen = initialOpen;
      details.addEventListener("toggle", () => {
        if (details.open === lastCommittedOpen) return;
        lastCommittedOpen = details.open;
        writeStoredNavGroup(groupKey, details.open);
      });
      navEl.append(details);
    } else {
      navEl.append(itemsWrap);
    }
  }

  let currentTheme = readStoredTheme();
  const themeButtons = ["auto", "light", "dark"].map((mode) => {
    const label = mode[0].toUpperCase() + mode.slice(1);
    const btn = el(
      "button",
      {
        type: "button",
        className: `wb-theme-btn${currentTheme === mode ? " is-active" : ""}`,
        "aria-pressed": String(currentTheme === mode),
      },
      label,
    );
    btn.addEventListener("click", () => {
      currentTheme = applyThemeMode(mode);
      for (const b of themeButtons) {
        const active = b.dataset.mode === currentTheme;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", String(active));
      }
    });
    btn.dataset.mode = mode;
    return btn;
  });

  const sidebarFooter = el(
    "div",
    { className: "wb-sidebar-footer" },
    el(
      "div",
      { className: "wb-theme-row" },
      el("span", { className: "wb-theme-label" }, "Theme"),
      el("div", { className: "wb-theme-group", role: "group", "aria-label": "Color theme" }, ...themeButtons),
    ),
  );

  sidebarEl.replaceChildren(brandLink, navEl, sidebarFooter);

  // =========================================================================
  // 2. Topbar (Breadcrumb, Variants, Permissions Pill/Popover, Model Switcher, Inspector)
  // =========================================================================

  const menuBtn = el(
    "button",
    {
      type: "button",
      className: "wb-menu-btn",
      "aria-label": "Toggle navigation",
      "aria-controls": "wb-sidebar",
      "aria-expanded": "false",
      title: "Toggle sidebar menu (Cmd/Ctrl+B)",
    },
    svgIcon(ICONS.menu, { size: 17 }),
  );
  syncSidebarAria();
  menuBtn.addEventListener("click", () => {
    if (isMobileViewport()) {
      setSidebarOpen(!sidebarOpen);
    } else {
      setSidebarCollapsed(!sidebarCollapsed);
    }
  });

  const crumbGroup = el("span", { className: "wb-crumb-group" }, isLoadingPage ? "Synthesizing" : activeRoute.group);
  const crumbTitle = el("span", { className: "wb-crumb-title" }, activeRoute.title);
  const crumbEl = el(
    "div",
    { className: "wb-crumb" },
    crumbGroup,
    el("span", { className: "wb-crumb-sep", "aria-hidden": "true" }, "/"),
    crumbTitle,
  );

  const navStatusDot = el("span", { className: "wb-dot accent" });
  const navStatusText = el("span", {}, isLoadingPage ? `Synthesizing ${activeRoute.title}...` : "");
  const navStatusEl = el("span", { className: "wb-nav-status", hidden: !isLoadingPage, role: "status", "aria-live": "polite" }, navStatusDot, navStatusText);

  let variantSwitchEl = null;
  if (activeRoute.item?.variants?.length > 1) {
    variantSwitchEl = el(
      "div",
      { className: "wb-variant-switch", role: "navigation", "aria-label": "Implementation variants" },
      ...activeRoute.item.variants.map((v) => {
        const vHref = normalizePath(v.href);
        const active = vHref === effectivePath;
        const props = {
          href: v.href,
          className: `wb-seg-link${active ? " is-active" : ""}${isLoadingPage && active ? " is-navigating" : ""}`,
          "data-wb-nav": "true",
          "data-route-href": vHref,
        };
        if (active) props["aria-current"] = "page";
        return el("a", props, v.label);
      }),
    );
  }

  const topbarLeft = el("div", { className: "wb-topbar-left" },
    menuBtn,
    crumbEl,
    variantSwitchEl,
    navStatusEl,
  );

  // Permissions Pill + Popover
  const permDot = el("span", { className: `wb-dot ${ssrPermAuto ? "ok" : "accent"}` });
  const permTriggerText = el("span", { className: "wb-perm-trigger-text" }, ssrPermAuto ? "Perms: Auto" : "Perms: Prompt");
  const permTriggerBtn = el(
    "button",
    {
      type: "button",
      className: "wb-perm-trigger",
      ...(SUPPORTS_POPOVER ? { popovertarget: "wb-perm-popover" } : {}),
      "aria-haspopup": "dialog",
      "aria-expanded": "false",
      "aria-label": "Manage host transport permissions",
      title: "Manage host transport permissions and auto-grant mode",
    },
    permDot,
    permTriggerText,
    svgIcon(ICONS.chevron, { size: 13 }),
  );

  const permStatusBadge = el("span", { className: "badge" }, "Prompt");
  const permAutoChk = el("input", { type: "checkbox" });
  const permAutoLabel = el("label", { className: "wb-check-row" }, permAutoChk, "Auto-grant all host permissions");
  const permListEl = el("div", { className: "wb-perm-list" }, el("div", { className: "muted" }, "Loading transports..."));

  const permPopover = el(
    "div",
    {
      id: "wb-perm-popover",
      className: "wb-perm-popover",
      role: "dialog",
      "aria-label": "Host transport permissions",
      ...(SUPPORTS_POPOVER ? { popover: "auto" } : { hidden: true }),
    },
    el("div", { className: "wb-popover-head" }, el("strong", {}, "Host Permissions"), permStatusBadge),
    permAutoLabel,
    permListEl,
  );

  const permWrap = el("div", { className: "wb-perm-wrap" }, permTriggerBtn, permPopover);

  function setPermPopoverOpen(open) {
    const target = Boolean(open);
    if (SUPPORTS_POPOVER) {
      try {
        const isOpen = permPopover.matches(":popover-open");
        if (target && !isOpen) permPopover.showPopover();
        else if (!target && isOpen) permPopover.hidePopover();
      } catch {}
      permPopoverOpen = permPopover.matches?.(":popover-open") ?? target;
      permTriggerBtn.setAttribute("aria-expanded", String(permPopoverOpen));
      return;
    }
    permPopoverOpen = target;
    permPopover.hidden = !permPopoverOpen;
    permTriggerBtn.setAttribute("aria-expanded", String(permPopoverOpen));
    if (permPopoverOpen) {
      setModelPopoverOpen(false);
      if (permListDirty && permSnapshot) renderPermList(permSnapshot);
      refreshPermissions();
    }
  }

  if (SUPPORTS_POPOVER) {
    permPopover.addEventListener("toggle", (ev) => {
      permPopoverOpen = ev.newState === "open";
      permTriggerBtn.setAttribute("aria-expanded", String(permPopoverOpen));
      if (permPopoverOpen) {
        if (permListDirty && permSnapshot) renderPermList(permSnapshot);
        refreshPermissions();
      }
    });
  } else {
    permTriggerBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setPermPopoverOpen(!permPopoverOpen);
    });
  }

  // Model Switcher Pill + Popover
  const modelDot = el("span", { className: ssrModelTone ? `wb-dot ${ssrModelTone}` : "wb-dot" });
  const modelTriggerText = el("span", { className: "wb-model-trigger-text" }, ssrModelLabel || "Model: loading...");
  const modelTriggerBtn = el(
    "button",
    {
      type: "button",
      className: "wb-model-trigger",
      ...(SUPPORTS_POPOVER ? { popovertarget: "wb-model-popover" } : {}),
      "aria-haspopup": "dialog",
      "aria-expanded": "false",
      title: "Configure synthesis LLM provider and cache",
    },
    modelDot,
    modelTriggerText,
    svgIcon(ICONS.chevron, { size: 13 }),
  );

  const modelStatusBadge = el("span", { className: "badge" }, "Loading...");
  const SPEED_PRESETS = {
    google: {
      fast: { model: "gemini-3.5-flash-lite", googleApi: "generateContent", reasoning: "minimal" },
      balanced: { model: "gemini-helium", googleApi: "interactions", reasoning: "auto" },
      deep: { model: "gemini-4-carbon", googleApi: "interactions", reasoning: "high" },
    },
    anthropic: {
      fast: { model: "claude-haiku-5-5", reasoning: "low" },
      balanced: { model: "claude-sonnet-5-6", reasoning: "auto" },
      deep: { model: "claude-opus-5-6", reasoning: "high" },
    },
    openai: {
      fast: { model: "gpt-6-luna", reasoning: "low" },
      balanced: { model: "gpt-6.2-sol", reasoning: "auto" },
      deep: { model: "gpt-6.3-astra", reasoning: "high" },
    },
    groq: {
      fast: { model: "openai/gpt-oss-20b", reasoning: "low" },
      balanced: { model: "openai/gpt-oss-120b", reasoning: "auto" },
      deep: { model: "openai/gpt-oss-120b", reasoning: "high" },
    },
    ollama: {
      fast: { model: "qwen2.5-coder:14b", reasoning: "low" },
      balanced: { model: "qwen3-coder:latest", reasoning: "auto" },
      deep: { model: "deepseek-r1:14b", reasoning: "high" },
    },
  };
  const presetMeta = [
    { key: "fast", label: "Fast", hint: "Lowest latency & minimal reasoning" },
    { key: "balanced", label: "Balanced", hint: "Adaptive low reasoning, escalates on retry" },
    { key: "deep", label: "Deep", hint: "Frontier model with high reasoning effort" },
  ];
  const speedPresetButtons = new Map();
  const speedPresetGroup = el(
    "div",
    { className: "wb-speed-presets", role: "group", "aria-label": "Synthesis speed presets" },
    ...presetMeta.map((p) => {
      const btn = el(
        "button",
        {
          type: "button",
          className: "wb-preset-btn",
          "data-speed-preset": p.key,
          "aria-pressed": "false",
          title: p.hint,
        },
        p.label,
      );
      speedPresetButtons.set(p.key, btn);
      return btn;
    }),
  );
  const speedPresetField = el("div", { className: "wb-field", hidden: true }, "Speed Preset", speedPresetGroup);
  const providerSel = el("select", { title: "LLM Provider" });
  const modelSel = el("select", { title: "Model ID" });
  const customInput = el("input", {
    type: "text",
    placeholder: "Enter custom model ID...",
    hidden: true,
    "aria-label": "Custom model ID",
  });
  const googleApiSel = el(
    "select",
    { title: "Google API endpoint" },
    ...(SUPPORTS_BASE_SELECT ? [makeSelectTrigger()] : []),
    makeRichSelectOption({
      value: "interactions",
      title: "Google Interactions API",
      badge: "Default",
      badgeKind: "ok",
      desc: "Default stateful @ai-sdk/google interactions endpoint",
    }),
    makeRichSelectOption({
      value: "generateContent",
      title: "Google generateContent API",
      badge: "REST",
      desc: "Standard unary generateContent fallback endpoint",
    }),
  );
  const googleApiField = el("label", { className: "wb-field", hidden: true }, "Google API", googleApiSel);
  const reasoningSel = el(
    "select",
    { title: "Synthesis reasoning effort" },
    ...(SUPPORTS_BASE_SELECT ? [makeSelectTrigger()] : []),
    makeRichSelectOption({
      value: "auto",
      title: "Auto (Adaptive)",
      badge: "Default",
      badgeKind: "ok",
      desc: "Minimal/low on attempt 1, escalates to medium on retry",
    }),
    makeRichSelectOption({
      value: "minimal",
      title: "Minimal",
      badge: "Fastest",
      desc: "Lowest thinking budget for Flash / Flash-Lite models",
    }),
    makeRichSelectOption({
      value: "low",
      title: "Low",
      desc: "Fast single-pass synthesis with concise planning",
    }),
    makeRichSelectOption({
      value: "medium",
      title: "Medium",
      desc: "Extra planning for complex multi-method specs",
    }),
    makeRichSelectOption({
      value: "high",
      title: "High",
      desc: "Deep reasoning for complex WebIDL / host contracts",
    }),
    makeRichSelectOption({
      value: "none",
      title: "None",
      desc: "Disable explicit reasoning effort where supported",
    }),
  );
  const reasoningField = el("label", { className: "wb-field", hidden: true }, "Reasoning Effort", reasoningSel);
  const cacheChk = el("input", { type: "checkbox", checked: true });
  const cacheLabel = el("label", { className: "wb-check-row" }, cacheChk, "Use disk artifact cache");
  const btnApply = el("button", { type: "button" }, "Apply");
  const btnReload = el("button", { type: "button", className: "primary" }, "Apply & Reload");

  const modelPopover = el(
    "div",
    {
      id: "wb-model-popover",
      className: "wb-model-popover",
      role: "dialog",
      "aria-label": "Synthesis model configuration",
      "data-spec-model-bar": "true",
      ...(SUPPORTS_POPOVER ? { popover: "auto" } : { hidden: true }),
    },
    el("div", { className: "wb-popover-head" }, el("strong", {}, "Synthesis Model"), modelStatusBadge),
    speedPresetField,
    el("label", { className: "wb-field" }, "Provider", providerSel),
    el("label", { className: "wb-field" }, "Model", modelSel, customInput),
    googleApiField,
    reasoningField,
    cacheLabel,
    el("div", { className: "wb-popover-actions" }, btnApply, btnReload),
  );

  const modelWrap = el("div", { className: "wb-model-wrap" }, modelTriggerBtn, modelPopover);

  function setModelPopoverOpen(open) {
    const target = Boolean(open);
    if (SUPPORTS_POPOVER) {
      try {
        const isOpen = modelPopover.matches(":popover-open");
        if (target && !isOpen) modelPopover.showPopover();
        else if (!target && isOpen) modelPopover.hidePopover();
      } catch {}
      modelPopoverOpen = modelPopover.matches?.(":popover-open") ?? target;
      modelTriggerBtn.setAttribute("aria-expanded", String(modelPopoverOpen));
      return;
    }
    modelPopoverOpen = target;
    modelPopover.hidden = !modelPopoverOpen;
    modelTriggerBtn.setAttribute("aria-expanded", String(modelPopoverOpen));
    if (modelPopoverOpen && permPopoverOpen) {
      permPopoverOpen = false;
      permPopover.hidden = true;
      permTriggerBtn.setAttribute("aria-expanded", "false");
    }
  }

  if (SUPPORTS_POPOVER) {
    modelPopover.addEventListener("toggle", (ev) => {
      modelPopoverOpen = ev.newState === "open";
      modelTriggerBtn.setAttribute("aria-expanded", String(modelPopoverOpen));
    });
  } else {
    modelTriggerBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setModelPopoverOpen(!modelPopoverOpen);
    });
  }

  // Inspector Toggle Buttons
  const streamToggleDot = el("span", { className: "wb-dot ok" });
  const streamToggleLabel = el("span", { className: "wb-insp-stream-label" }, "Stream");
  const streamToggleTimer = el("span", { className: "wb-insp-stream-timer", hidden: true }, "");
  const btnToggleStream = el(
    "button",
    { type: "button", className: "wb-insp-btn wb-insp-stream-btn", title: "Live Synthesis Stream", "aria-label": "Live Stream" },
    streamToggleDot,
    streamToggleLabel,
    streamToggleTimer,
  );
  const btnToggleCode = el("button", { type: "button", className: "wb-insp-btn", title: "Declared Specs & Source Code" }, "Code");
  const provCountBadge = el("span", { className: "wb-insp-count is-zero" }, "0");
  const btnToggleProv = el("button", { type: "button", className: "wb-insp-btn", title: "Provenance & Verification", "aria-label": "Provenance" }, "Prov", provCountBadge);
  const diagCountBadge = el(
    "span",
    { className: ssrDiagTotal > 0 ? "wb-insp-count" : "wb-insp-count is-zero" },
    String(ssrDiagTotal),
  );
  const btnToggleDiag = el("button", { type: "button", className: "wb-insp-btn", title: "Browser & Transport Diagnostics", "aria-label": "Diagnostics" }, "Diag", diagCountBadge);
  const btnToggleAi = el("button", { type: "button", className: "wb-insp-btn", title: "AI Assist Copilot (Cmd/Ctrl+K)", "aria-label": "AI Assist" }, "AI");

  const inspectorToggleGroup = el(
    "div",
    { className: "wb-inspector-toggles", role: "group", "aria-label": "Runtime inspector panels" },
    btnToggleStream,
    btnToggleCode,
    btnToggleProv,
    btnToggleDiag,
    btnToggleAi,
  );

  const topbarRight = el("div", { className: "wb-topbar-right" }, permWrap, modelWrap, inspectorToggleGroup);
  topbarEl.replaceChildren(topbarLeft, topbarRight);

  // =========================================================================
  // 2B. Always-Visible Runtime Status Strip & In-Browser Consent Action Banner
  // =========================================================================

  const stripPill = el("span", { className: "badge ok" }, "Idle");
  const stripDesc = el("span", { className: "wb-status-desc" }, "Runtime ready — trigger a demo, WebIDL synthesis, or window.api.* call.");
  const stripMicroSteps = el(
    "div",
    { className: "wb-micro-steps", "aria-label": "Synthesis pipeline steps" },
    ...MICRO_STEP_LABELS.map((lbl) => el("span", { className: "wb-micro-step" }, lbl)),
  );
  const stripWatchBtn = el("button", { type: "button", className: "wb-btn-sm" }, "Watch Stream");
  stripWatchBtn.addEventListener("click", () => toggleInspector("stream"));

  const statusStripEl = el(
    "div",
    { className: "wb-status-strip", id: "wb-status-strip", role: "status", "aria-live": "polite" },
    el("div", { className: "wb-status-left" }, stripPill, stripDesc),
    el("div", { className: "wb-status-right" }, stripMicroSteps, stripWatchBtn),
  );

  const consentBarMsg = el("div", { className: "wb-consent-bar-msg" });
  const btnConsentAllow = el("button", { type: "button", className: "primary wb-btn-sm" }, "Allow Once");
  const btnConsentAuto = el("button", { type: "button", className: "wb-btn-sm" }, "Allow All (Auto-Grant)");
  const btnConsentDeny = el("button", { type: "button", className: "wb-btn-sm" }, "Deny");
  const consentBarEl = el(
    "div",
    { className: "wb-consent-bar", id: "wb-consent-bar", role: "alert", hidden: true },
    consentBarMsg,
    el("div", { className: "wb-consent-bar-actions" }, btnConsentAllow, btnConsentAuto, btnConsentDeny),
  );

  const existingStrip = document.getElementById("wb-status-strip");
  const existingConsent = document.getElementById("wb-consent-bar");
  if (existingStrip) {
    existingStrip.replaceWith(statusStripEl);
  } else if (bodyWrapEl && stageEl) {
    bodyWrapEl.insertBefore(statusStripEl, stageEl);
  }
  if (existingConsent) {
    existingConsent.replaceWith(consentBarEl);
  } else if (bodyWrapEl && stageEl) {
    bodyWrapEl.insertBefore(consentBarEl, stageEl);
  }

  // Compact 1-line Collapsible Execution Flow Summary at top of .wb-main
  let flowRailEl = null;
  let flowSummaryEl = null;
  let flowBodyEl = null;
  if (mainEl) {
    flowSummaryEl = el("summary", {});
    flowBodyEl = el("div", { className: "wb-flow-compact-body" });
    flowRailEl = el(
      "details",
      { className: "wb-flow-compact", id: "wb-flow-rail", "aria-label": "Page execution flow" },
      flowSummaryEl,
      flowBodyEl,
    );
    const existingFlowRail = document.getElementById("wb-flow-rail");
    if (existingFlowRail) {
      existingFlowRail.replaceWith(flowRailEl);
    } else {
      mainEl.insertBefore(flowRailEl, mainEl.firstChild);
    }
  }

  function renderFlowRail() {
    if (!flowRailEl || !flowSummaryEl || !flowBodyEl) return;
    const meta = PAGE_FLOW_META[effectivePath] || PAGE_FLOW_META[rawPage] || {
      declaration: "Workbench Page",
      loadTiming: "Standard",
      transports: "auto",
    };

    const provEntries = Array.isArray(navigator.__specProvenance) ? navigator.__specProvenance : [];
    const dynCount = window.api && typeof window.api.__inspect === "function"
      ? (window.api.__inspect().materialized || []).length
      : 0;
    const runningJob = streamState.currentJob()?.status === "running" ? streamState.currentJob() : null;

    let runtimeState = "Idle";
    if (runningJob) {
      runtimeState = `Running (${runningJob.stage})`;
    } else if (provEntries.length > 0) {
      const latest = provEntries[provEntries.length - 1];
      runtimeState = latest.materialized === false
        ? "Lazy Proxy armed"
        : `${provEntries.length} verified (${latest.cached ? "cached" : "fresh"})`;
    } else if (dynCount > 0) {
      runtimeState = `${dynCount} window.api.* bound`;
    } else if (typeof window.__specRuntimeCall === "function") {
      runtimeState = "CDP Bridge active";
    } else {
      runtimeState = "Static / Server mode";
    }

    flowSummaryEl.replaceChildren(
      el("strong", {}, meta.declaration),
      el("span", {}, "·"),
      el("span", {}, meta.loadTiming),
      el("span", {}, "·"),
      el("span", {}, runtimeState),
    );

    const chips = [
      ["Format", meta.declaration],
      ["Load", meta.loadTiming],
      ["Transport", meta.transports],
      ["State", runtimeState],
    ];

    const nodes = [];
    chips.forEach(([k, v], idx) => {
      if (idx > 0) nodes.push(el("span", { className: "wb-flow-arrow", "aria-hidden": "true" }, "->"));
      nodes.push(
        el(
          "span",
          { className: "wb-flow-chip" },
          el("span", { className: "wb-flow-chip-k" }, k),
          el("span", { className: "wb-flow-chip-v" }, v),
        ),
      );
    });
    flowBodyEl.replaceChildren(...nodes);
  }

  // =========================================================================
  // 2C. Permissions API Wiring (/api/permissions)
  // =========================================================================

  let permSnapshot = null;
  let permListDirty = true;

  async function postPermissionAction(payload) {
    try {
      const res = await fetch("/api/permissions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.ok) {
          applyPermissionsSnapshot(data);
        }
      }
    } catch {}
    await refreshPermissions();
  }

  function renderPermList(snap) {
    permListDirty = false;
    const autoOn = Boolean(snap?.autoConsent);
    const currentOrigin = location.origin;
    const grantMap = new Map();
    for (const g of snap?.grants || []) {
      const o = g.origin || "";
      const t = g.transport || "";
      if (!o || o === currentOrigin || o === "*") {
        grantMap.set(t, g.status || (g.revoked ? "revoked" : "granted"));
      }
    }
    const pendingSet = new Set((snap?.pending || []).map((p) => p.transport));
    const transports = snap?.transports || [];

    if (!transports.length) {
      permListEl.replaceChildren(el("div", { className: "muted" }, "No host transports reported."));
      return;
    }

    permListEl.replaceChildren(
      ...transports.map((t) => {
        const name = t.name;
        const st = grantMap.get(name) || (pendingSet.has(name) ? "pending" : (autoOn ? "auto" : "prompt"));
        const isGranted = st === "granted" || st === "auto";
        const isRevoked = st === "revoked";
        const badgeCls = isGranted ? "badge ok" : isRevoked ? "badge err" : "badge warn";
        const badgeLabel = st === "auto" ? "Auto" : isGranted ? "Granted" : isRevoked ? "Revoked" : st === "pending" ? "Pending" : "Prompt";

        const actionBtn = el(
          "button",
          { type: "button", className: "wb-btn-sm" },
          isGranted ? "Revoke" : "Grant",
        );
        actionBtn.addEventListener("click", () => {
          postPermissionAction({
            action: isGranted ? "revoke" : "grant",
            origin: currentOrigin,
            transport: name,
          });
        });

        return el(
          "div",
          { className: "wb-perm-row" },
          el(
            "div",
            { className: "wb-perm-row-info" },
            el("span", { className: "wb-perm-row-name", title: t.description || name }, name),
          ),
          el("div", { className: "wb-perm-row-actions" }, el("span", { className: badgeCls }, badgeLabel), actionBtn),
        );
      }),
    );
  }

  function applyPermissionsSnapshot(snap) {
    if (!snap) return;
    permSnapshot = snap;
    const autoOn = Boolean(snap.autoConsent);
    permAutoChk.checked = autoOn;
    permTriggerText.textContent = autoOn ? "Perms: Auto" : "Perms: Prompt";
    permDot.className = `wb-dot ${autoOn ? "ok" : (snap.pending?.length ? "warn" : "accent")}`;
    permStatusBadge.textContent = `${autoOn ? "Auto-Grant ON" : "Prompt"} (${(snap.transports || []).length})`;
    permStatusBadge.className = autoOn ? "badge ok" : "badge warn";

    if (permPopoverOpen) {
      renderPermList(snap);
    } else {
      permListDirty = true;
    }
  }

  async function refreshPermissions() {
    try {
      const res = await fetch("/api/permissions", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.ok) {
        applyPermissionsSnapshot(data);
        if (Array.isArray(data.pending)) {
          streamState.pendingConsents = data.pending;
          renderConsentBanner();
          renderStatusStrip();
        }
      }
    } catch {}
  }

  permAutoChk.addEventListener("change", () => {
    postPermissionAction({ action: "set-auto-grant", enabled: permAutoChk.checked });
  });

  btnConsentAllow.addEventListener("click", () => {
    const first = streamState.pendingConsents[0];
    if (!first) return;
    postPermissionAction({ action: "resolve-consent", origin: first.origin, transport: first.transport, allowed: true });
  });
  btnConsentAuto.addEventListener("click", () => {
    postPermissionAction({ action: "set-auto-grant", enabled: true });
  });
  btnConsentDeny.addEventListener("click", () => {
    const first = streamState.pendingConsents[0];
    if (!first) return;
    postPermissionAction({ action: "resolve-consent", origin: first.origin, transport: first.transport, allowed: false });
  });

  // =========================================================================
  // 3. Unified Collapsible Inspector (#wb-inspector)
  // =========================================================================

  const tabBtnStream = el("button", { type: "button", className: "wb-inspector-tab", role: "tab", "aria-selected": "true" }, "Stream");
  const tabBtnCode = el("button", { type: "button", className: "wb-inspector-tab", role: "tab", "aria-selected": "false" }, "Code");
  const tabBtnProv = el("button", { type: "button", className: "wb-inspector-tab", role: "tab", "aria-selected": "false" }, "Prov");
  const tabBtnDiag = el("button", { type: "button", className: "wb-inspector-tab", role: "tab", "aria-selected": "false" }, "Diag");
  const tabBtnAi = el("button", { type: "button", className: "wb-inspector-tab", role: "tab", "aria-selected": "false" }, "AI Assist");
  const closeInspBtn = el(
    "button",
    { type: "button", className: "wb-icon-btn", "aria-label": "Close inspector", title: "Close inspector" },
    svgIcon(ICONS.close, { size: 15 }),
  );

  const inspectorHead = el(
    "div",
    { className: "wb-inspector-head" },
    el("div", { className: "wb-inspector-tabs", role: "tablist" }, tabBtnStream, tabBtnCode, tabBtnProv, tabBtnDiag, tabBtnAi),
    closeInspBtn,
  );

  const inspectorStreamView = createLiveStreamView({ compact: true, includeRpcTimeline: true });
  const streamPanel = el("div", { className: "wb-panel", role: "tabpanel" }, inspectorStreamView.root);

  const codeTabRow = el("div", { className: "tab-row" });
  const codeCopyBtn = el("button", { type: "button", className: "wb-btn-sm" }, "Copy");
  const codeStudioBtn = el("button", { type: "button", className: "wb-btn-sm", hidden: true }, "Edit in Studio ->");
  const codePre = el("pre", { className: "code-block" }, "Open Code tab to load experiment source...");
  const codePanel = el(
    "div",
    {
      className: "wb-panel",
      role: "tabpanel",
      id: "experiment-source-drawer",
      hidden: true,
    },
    codeTabRow,
    codePre,
  );

  const provPanel = el("div", { className: "wb-panel", role: "tabpanel", hidden: true });
  const diagPanel = el("div", { className: "wb-panel", role: "tabpanel", hidden: true });

  // AI Assist Panel (global LLM copilot across specs, transports, primitives, and diagnostics)
  const aiTaskSel = el(
    "select",
    { id: "wb-ai-task", "aria-label": "AI Assist task" },
    el("option", { value: "auto" }, "Auto-route task"),
    el("option", { value: "diagnose-fix" }, "Diagnose & fix error"),
    el("option", { value: "build-suite" }, "Build all modes (/build.html)"),
    el("option", { value: "spec-idl" }, "Draft WebIDL spec"),
    el("option", { value: "host-transport" }, "Draft host-* transport"),
    el("option", { value: "primitive" }, "Design CSS/DOM primitive"),
    el("option", { value: "demo-app" }, "Generate Live App demo"),
    el("option", { value: "hf-api" }, "Map HF model -> Web API"),
  );
  const aiPromptInput = el("textarea", {
    id: "wb-ai-prompt",
    placeholder: "Describe a WebIDL API, CSS layout/DOM primitive, host-* bridge, or error to inspect (Cmd/Ctrl+Enter to submit)...",
    "aria-label": "AI Assist prompt",
    style: "min-height:4.8rem;font-family:var(--font-sans);font-size:0.84rem",
  });
  const aiSubmitBtn = el("button", { type: "button", className: "primary wb-btn-sm" }, "Ask AI");
  const aiClearBtn = el("button", { type: "button", className: "wb-btn-sm" }, "Clear");
  const aiStatusBadge = el("span", { className: "badge" }, "Ready");
  const aiResultBox = el("div", { className: "ai-assist-card", hidden: true });

  const aiQuickStrip = el(
    "div",
    { className: "studio-template-strip" },
    ...[
      ["Fix latest error", "diagnose-fix", "Analyze and fix the latest browser or transport diagnostic on this page."],
      ["Draft WebIDL", "spec-idl", "Draft a clean navigator.* WebIDL capability with AbortSignal support."],
      ["Build all modes ->", "build-suite", "Create a capability with Inline WebIDL, Prose, SRI Link, Lazy Link, Proxy, and Host Transport."],
      ["Host transport", "host-transport", "Draft a bounded host-* DNS or CLI inspection transport over ctx.* primitives."],
      ["CSS / DOM primitive", "primitive", "Design a fluid multi-panel CSS bento layout with resize-aware tokens."],
    ].map(([label, t, p]) => {
      const b = el("button", { type: "button", className: "studio-template-btn" }, label);
      b.addEventListener("click", () => {
        aiTaskSel.value = t;
        aiPromptInput.value = p;
        aiPromptInput.focus();
      });
      return b;
    }),
  );

  const aiPanel = el(
    "div",
    { className: "wb-panel ai-assist-panel", role: "tabpanel", hidden: true },
    el("div", { className: "row", style: "margin:0;justify-content:space-between" }, el("strong", { style: "font-size:0.84rem" }, "AI Assist Copilot"), aiStatusBadge),
    el("div", { className: "muted", style: "font-size:0.78rem" }, "Draft WebIDL contracts, CSS/DOM primitives, host-* transports, demos, or troubleshoot live errors using the active model."),
    aiTaskSel,
    aiQuickStrip,
    aiPromptInput,
    el("div", { className: "studio-actions" }, aiSubmitBtn, aiClearBtn, el("a", { className: "pill-link", href: "/build.html", "data-wb-nav": "true", style: "margin-left:auto" }, "Open Full Builder ->")),
    aiResultBox,
  );

  const inspectorBody = el("div", { className: "wb-inspector-body" }, streamPanel, codePanel, provPanel, diagPanel, aiPanel);
  inspectorEl.replaceChildren(inspectorHead, inspectorBody);

  let activeCodeSubTab = "spec";
  let sourcePayload = null;
  let sourceDirty = false;
  let loadingSource = false;

  const CODE_TABS = [
    { id: "spec", label: "Spec / HTML Tag" },
    { id: "author", label: "Author JS" },
    { id: "synthesized", label: "Synthesized JS" },
    { id: "transport", label: "Transport & Host Code" },
    { id: "html", label: "Full HTML" },
  ];

  function collectSynthesizedText() {
    const sections = [];
    const prov = Array.isArray(navigator.__specProvenance) ? navigator.__specProvenance : [];
    const scripts = [...document.querySelectorAll("script[data-spec-mount]")];
    for (const s of scripts) {
      sections.push(`// Injected shim for ${s.dataset.specMount} (hash: ${s.dataset.specHash || "n/a"})\n${s.textContent.trim()}`);
    }
    if (window.__specMountedShims instanceof Map) {
      for (const item of window.__specMountedShims.values()) {
        if (!item?.code) continue;
        sections.push(`// Dynamically mounted shim for ${item.mount || "capability"} via [${item.transport || "pure-js"}]\n${item.code.trim()}`);
      }
    }
    const activeHost = window.__specActiveHostTransport;
    if (activeHost?.code) {
      sections.push(`// Host transport ${activeHost.name} (${activeHost.installed ? "LIVE" : "DRAFT"})\n${activeHost.code.trim()}`);
    }
    if (window.api && typeof window.api.__inspect === "function") {
      const dyn = window.api.__inspect().materialized || [];
      for (const item of dyn) {
        sections.push(`// Dynamic window.api.${item.path} -> [${item.plan?.matchedTransports?.join(", ") || "pure-js"}]\n${item.code || ""}`);
      }
    }
    if (!sections.length && prov.some((p) => p.materialized === false)) {
      return "// Lazy Proxy shell active on window/navigator. Trigger the capability (e.g. click observe/run) to synthesize and view the generated implementation here.";
    }
    return sections.length
      ? sections.join("\n\n// ----------------------------------------\n\n")
      : "// No synthesized capability code active on this page yet. Build a capability, run a preview, or invoke a Proxy capability first.";
  }

  function renderCodeTab() {
    const hasDeclSpec = Boolean(sourcePayload?.specDeclarations?.length);
    codeStudioBtn.hidden = !hasDeclSpec;

    codeTabRow.replaceChildren(
      ...CODE_TABS.map((t) => {
        const b = el(
          "button",
          {
            type: "button",
            className: `tab-btn${activeCodeSubTab === t.id ? " active" : ""}`,
          },
          t.label,
        );
        b.addEventListener("click", () => {
          activeCodeSubTab = t.id;
          renderCodeTab();
        });
        return b;
      }),
      el("span", { style: "flex:1 1 auto" }),
      codeStudioBtn,
      codeCopyBtn,
    );

    if (!sourcePayload) return;

    let text = "";
    if (activeCodeSubTab === "spec") {
      if (sourcePayload.specDeclarations?.length) {
        text = sourcePayload.specDeclarations
          .map((d) => {
            const parts = [`<!-- ${d.kind} mount=${d.mount} transport=${d.transport} format=${d.format} -->`];
            if (d.tagSnippet) parts.push(d.tagSnippet);
            if (d.href && d.content) parts.push(`\n/* Linked spec file: ${d.href} */\n${d.content}`);
            return parts.join("\n");
          })
          .join("\n\n");
      } else {
        text = "// Zero-spec page: no declarative spec tags exist in HTML.\n// Calls to window.api.* are intercepted at runtime by a recursive Proxy and matched against allowlisted host transports.";
      }
    } else if (activeCodeSubTab === "author") {
      text = sourcePayload.authorScripts?.length
        ? sourcePayload.authorScripts.map((s) => `// <script type="${s.type}">\n${s.content}`).join("\n\n")
        : "// No inline author script found on this page.";
    } else if (activeCodeSubTab === "synthesized") {
      text = collectSynthesizedText();
    } else if (activeCodeSubTab === "transport") {
      const blocks = [];
      const rtList = Array.isArray(sourcePayload.runtimeTransports) ? [...sourcePayload.runtimeTransports] : [];
      const activeHost = window.__specActiveHostTransport;
      if (activeHost?.name && !rtList.some((rt) => rt.name === activeHost.name)) {
        rtList.unshift({
          name: activeHost.name,
          description: activeHost.description || "",
          installed: Boolean(activeHost.installed),
          approved: Boolean(activeHost.approved),
          requestedCli: Array.isArray(activeHost.requestedCli) ? activeHost.requestedCli : [],
          schemaText: activeHost.schemaText || "",
          code: activeHost.code || "",
        });
      }
      for (const rt of rtList) {
        const statusTag = rt.installed ? "[LIVE]" : "[DRAFT]";
        const cliLine = rt.requestedCli?.length ? `requestedCli: [${rt.requestedCli.join(", ")}]\n` : "";
        const schemaBlock = rt.schemaText ? `${rt.schemaText}\n` : "";
        const codeBlock = rt.code ? `\n// Generated Host Transport Code (${rt.name})\n${rt.code}` : "";
        blocks.push(`=== ${statusTag} ${rt.name} ===\n${rt.description || ""}\n${cliLine}${schemaBlock}${codeBlock}`);
      }
      for (const t of sourcePayload.transportSchemas || []) {
        if (rtList.some((rt) => rt.name === t.name)) continue;
        blocks.push(`[${t.name} v${t.schemaVersion}] ${t.description}\n${t.schemaText}`);
      }
      text = blocks.length ? blocks.join("\n\n") : "// No transports registered.";
    } else {
      text = sourcePayload.rawHtml || "";
    }
    codePre.textContent = text;
  }

  codeStudioBtn.addEventListener("click", () => {
    const first = sourcePayload?.specDeclarations?.[0];
    if (!first) return;
    const slugBase = String(first.mount || "page-spec")
      .replace(/^(navigator|window)\./, "")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase() || "page-spec";
    const importPayload = {
      slug: slugBase,
      title: `${first.mount || slugBase} (Imported Spec)`,
      mount: first.mount || "navigator.customApi",
      transport: first.transport || "auto",
      idl: String(first.content || "").trim(),
      notes: `Imported from ${location.pathname} (${first.kind})`,
      sampleTest: `return ${first.mount || "navigator.customApi"};`,
    };
    try {
      sessionStorage.setItem("wb-studio-import", JSON.stringify(importPayload));
      location.assign("/idl-studio.html?import=session");
    } catch {}
  });

  async function ensureSourceLoaded({ force = false } = {}) {
    if (sourcePayload && !force && !sourceDirty) {
      renderCodeTab();
      return;
    }
    if (loadingSource) {
      return;
    }
    loadingSource = true;
    if (!sourcePayload) codePre.textContent = "Loading experiment source...";
    const target = isLoadingPage && options.loadingTarget ? normalizePath(options.loadingTarget) : normalizePath(location.pathname);
    const pageParam = target === "/" ? "/index.html" : target;
    try {
      const r = await fetch(`/api/demo-source?page=${encodeURIComponent(pageParam)}`, { cache: "no-store" });
      if (!r.ok) {
        codePre.textContent = `Could not load demo source (HTTP ${r.status}).`;
        return;
      }
      sourcePayload = await r.json();
      sourceDirty = false;
      renderCodeTab();
    } catch {
      codePre.textContent = "Start the local demo server to inspect raw HTML, spec files, and host transport schemas.";
    } finally {
      loadingSource = false;
    }
  }

  codeCopyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(codePre.textContent || "");
      codeCopyBtn.textContent = "Copied";
      setTimeout(() => { codeCopyBtn.textContent = "Copy"; }, 1200);
    } catch {}
  });

  let provenanceSelector = options.provenanceSelector || "#provenance-panel";

  function buildProvenanceCard(p) {
    const pending = p.materialized === false;
    const statusBadge = pending
      ? el("span", { className: "badge warn" }, "Lazy Proxy (pending call)")
      : el("span", { className: p.verification?.ok ? "badge ok" : "badge err" }, p.verification?.ok ? "Verified in node:vm" : "Verification Failed");

    const modelLabel = p.googleApi ? `${p.provider}/${p.model} (${p.googleApi})` : `${p.provider}/${p.model}`;

    const assertionList = (p.verification?.assertions || []).length
      ? el(
          "ul",
          { className: "wb-verify-list" },
          ...(p.verification?.assertions || []).map((a) =>
            el(
              "li",
              { className: a.ok ? "wb-verify-pass" : "wb-verify-fail" },
              `${a.ok ? "[PASS]" : "[FAIL]"} ${a.name}`,
            ),
          ),
        )
      : null;

    return el(
      "div",
      { className: "wb-prov-card" },
      el(
        "div",
        { className: "row", style: "margin:0" },
        statusBadge,
        el("span", { className: "badge" }, p.cached ? "Cache Hit" : pending ? "Zero-fetch Shell" : "Fresh Synthesis"),
        el("span", { className: "badge" }, modelLabel),
      ),
      el("div", {}, el("strong", {}, "Mount: "), el("code", {}, p.mount), " via ", el("code", {}, p.transport || "auto")),
      el(
        "div",
        { className: "wb-prov-meta" },
        `Format: ${p.format} · Source: ${p.sourceKind} · Synthesis: ${p.synthesisMs || 0}ms · Resolve: ${p.resolveMs || 0}ms`,
      ),
      p.href ? el("div", { className: "wb-prov-meta" }, `Spec URL: ${p.href}`) : null,
      el(
        "div",
        { className: "wb-prov-meta" },
        `Spec hash: ${p.specHash?.slice(0, 16) || "n/a"}... · Artifact: ${p.artifactKey?.slice(0, 16) || "n/a"}...`,
      ),
      p.integrity ? el("div", { className: "wb-prov-meta" }, `SRI: ${p.integrity}`) : null,
      assertionList,
    );
  }

  function renderProvenance(selector = provenanceSelector) {
    provenanceSelector = selector;
    const entries = Array.isArray(navigator.__specProvenance) ? navigator.__specProvenance : [];

    provCountBadge.textContent = String(entries.length);
    provCountBadge.className = entries.length > 0 ? "wb-insp-count" : "wb-insp-count is-zero";

    const runtimeConnected = Boolean(
      streamState?.connected ||
      window.api?.__isDynamicApiProxy ||
      typeof window.__specRuntimeCall === "function",
    );

    if (!entries.length) {
      provPanel.replaceChildren(
        el(
          "div",
          { className: "wb-prov-card" },
          el(
            "strong",
            {},
            runtimeConnected
              ? "Runtime Connected — No Capability Mounted Yet"
              : "Synthesized Runtime Inactive",
          ),
          el(
            "p",
            { className: "muted" },
            runtimeConnected
              ? "Build a capability, run a preview, or invoke window.api.* to inspect synthesis provenance and generated code here."
              : "This page either opened outside the Interceptium CDP proxy, or uses lazy/dynamic Proxy shells that synthesize only on first invocation.",
          ),
        ),
      );
    } else {
      provPanel.replaceChildren(...entries.map(buildProvenanceCard));
    }

    renderFlowRail();

    const host = document.querySelector(selector);
    if (!host) return;

    const inspectProvBtn = el("button", { type: "button", className: "wb-btn-sm" }, "Inspect Provenance");
    inspectProvBtn.addEventListener("click", () => openInspector("provenance"));
    const inspectCodeBtn = el("button", { type: "button", className: "wb-btn-sm" }, "View Code");
    inspectCodeBtn.addEventListener("click", () => openInspector("code"));

    if (!entries.length) {
      host.replaceChildren(
        el(
          "div",
          { className: "wb-prov-strip" },
          el(
            "div",
            { className: "wb-prov-strip-main" },
            el("span", { className: runtimeConnected ? "badge ok" : "badge" }, runtimeConnected ? "Runtime: connected" : "Runtime: idle / lazy"),
            el(
              "span",
              { className: "muted" },
              runtimeConnected
                ? "Build a capability, run a preview, or call window.api.* to record synthesis provenance."
                : "Trigger a capability call or open via the Interceptium CDP proxy to inspect synthesis provenance.",
            ),
          ),
          el("div", { className: "wb-prov-strip-actions" }, inspectCodeBtn, inspectProvBtn),
        ),
      );
      return;
    }

    const latest = entries[entries.length - 1];
    const pending = latest.materialized === false;
    const statusBadge = pending
      ? el("span", { className: "badge warn" }, "Lazy Proxy")
      : el("span", { className: latest.verification?.ok ? "badge ok" : "badge err" }, latest.verification?.ok ? "Verified (node:vm)" : "Verify Failed");
    const cacheBadge = el("span", { className: "badge" }, latest.cached ? "Cache Hit" : pending ? "Zero-fetch" : "Fresh");
    const modelStr = `${latest.provider}/${latest.model}`;
    const summaryText = entries.length > 1
      ? `${entries.length} capabilities active · latest ${latest.mount}`
      : `${latest.mount} via ${latest.transport || "auto"} · ${latest.resolveMs || latest.synthesisMs || 0}ms`;

    host.replaceChildren(
      el(
        "div",
        { className: "wb-prov-strip" },
        el(
          "div",
          { className: "wb-prov-strip-main" },
          statusBadge,
          cacheBadge,
          el("span", { className: "badge" }, modelStr),
          el("span", { className: "muted" }, summaryText),
        ),
        el("div", { className: "wb-prov-strip-actions" }, inspectCodeBtn, inspectProvBtn),
      ),
    );
  }

  // =========================================================================
  // 3B. Browser Observability & Self-Healing Diagnostics Panel
  // =========================================================================

  let diagSnapshot = {
    summary: { total: ssrDiagTotal, errors: 0, warnings: 0, layoutShifts: 0, longTasks: 0 },
    events: [],
    markdownReport: "",
  };

  function updateDiagBadge(summary) {
    const s = summary || diagSnapshot.summary || {};
    const total = Number(s.total || 0);
    diagCountBadge.textContent = String(total);
    diagCountBadge.className = total > 0 ? "wb-insp-count" : "wb-insp-count is-zero";
  }

  async function refreshDiagnostics() {
    try {
      const res = await fetch("/api/diagnostics", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.ok) {
        diagSnapshot = {
          summary: data.summary || diagSnapshot.summary,
          events: Array.isArray(data.events) ? data.events : [],
          markdownReport: data.markdownReport || "",
        };
        updateDiagBadge(diagSnapshot.summary);
        renderDiagnosticsPanel();
      }
    } catch {}
  }

  async function runDiagHealAction(diagEvent, action) {
    if (action.kind === "open-host-builder") {
      const url = `/os-capabilities.html?tab=builder${action.idea ? `&idea=${encodeURIComponent(action.idea)}` : ""}`;
      window.location.assign(url);
      return null;
    }
    if (action.kind === "copy-agent-report") {
      const reportRes = await fetch(`/api/diagnostics?id=${encodeURIComponent(diagEvent.id)}`, { cache: "no-store" }).catch(() => null);
      const reportData = reportRes?.ok ? await reportRes.json() : null;
      const md = reportData?.markdownReport || `${diagEvent.code}: ${diagEvent.message}\nDiagnosis: ${diagEvent.diagnosis}`;
      await navigator.clipboard?.writeText(md).catch(() => {});
      return { ok: true, message: "Copied Markdown bug report to clipboard." };
    }
    const res = await fetch("/api/diagnostics/heal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        diagnosticId: diagEvent.id,
        actionKind: action.kind,
        origin: action.origin || diagEvent.origin || location.origin,
        transport: action.transport || diagEvent.transport || "",
        mount: action.mount || diagEvent.mount || "",
      }),
    });
    const out = await res.json();
    if (!res.ok || !out.ok) {
      throw new Error(out.error || `HTTP ${res.status}`);
    }
    if (out.action === "repair-idl-shim" && out.code) {
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      await new AsyncFunction(out.code)();
      window.dispatchEvent(new CustomEvent("spec-materialized", { detail: { mount: out.spec?.mount, source: "self-heal" } }));
    }
    if (out.action === "grant-consent") {
      await refreshPermissions();
    }
    await refreshDiagnostics();
    return out;
  }

  let diagPanelDirty = true;

  function renderDiagnosticsPanel() {
    const s = diagSnapshot.summary || {};
    const events = diagSnapshot.events || [];
    updateDiagBadge(s);
    if (!(inspectorOpen && activeInspectorTab === "diagnostics")) {
      diagPanelDirty = true;
      return;
    }
    diagPanelDirty = false;

    const summaryGrid = el(
      "div",
      { className: "diag-summary-grid" },
      el("div", { className: "diag-stat" }, el("div", { className: "diag-stat-val" }, String(s.errors || 0)), el("div", { className: "diag-stat-lbl" }, "Errors")),
      el("div", { className: "diag-stat" }, el("div", { className: "diag-stat-val" }, String(s.warnings || 0)), el("div", { className: "diag-stat-lbl" }, "Warnings")),
      el("div", { className: "diag-stat" }, el("div", { className: "diag-stat-val" }, String(s.layoutShifts || 0)), el("div", { className: "diag-stat-lbl" }, "CLS")),
      el("div", { className: "diag-stat" }, el("div", { className: "diag-stat-val" }, String(s.longTasks || 0)), el("div", { className: "diag-stat-lbl" }, "Long Tasks")),
    );

    const btnFlush = el("button", { type: "button", className: "wb-btn-sm" }, "Refresh / Flush");
    btnFlush.addEventListener("click", async () => {
      await window.__specTelemetry?.flush?.();
      await refreshDiagnostics();
    });
    const btnCopyAll = el("button", { type: "button", className: "wb-btn-sm" }, "Copy All Report");
    btnCopyAll.addEventListener("click", async () => {
      await refreshDiagnostics();
      await navigator.clipboard?.writeText(diagSnapshot.markdownReport || "No diagnostics recorded.").catch(() => {});
      btnCopyAll.textContent = "Copied";
      setTimeout(() => { btnCopyAll.textContent = "Copy All Report"; }, 1200);
    });
    const btnClear = el("button", { type: "button", className: "wb-btn-sm" }, "Clear");
    btnClear.addEventListener("click", async () => {
      await fetch("/api/diagnostics", { method: "DELETE" }).catch(() => {});
      await refreshDiagnostics();
    });

    const toolbar = el(
      "div",
      { className: "diag-toolbar" },
      el("strong", { style: "font-size:0.84rem" }, "Observers & Self-Heal Advisor"),
      el("div", { className: "studio-actions" }, btnFlush, btnCopyAll, btnClear),
    );

    if (!events.length) {
      diagPanel.replaceChildren(
        toolbar,
        summaryGrid,
        el(
          "div",
          { className: "wb-prov-card" },
          el("strong", {}, "No browser or transport issues recorded"),
          el(
            "p",
            { className: "muted", style: "margin:0.3rem 0 0" },
            "ReportingObserver, PerformanceObserver (CLS, longtask, LoAF, slow /api/*), uncaught errors, IDE iframe exceptions, and TransportRouter failures stream here automatically.",
          ),
        ),
      );
      return;
    }

    const cards = events.slice(0, 40).map((d) => {
      const sevCls = d.severity === "error" ? "is-error" : "is-warn";
      const sevBadgeCls = d.severity === "error" ? "badge err" : "badge warn";
      const healOutPre = el("pre", { hidden: true, style: "margin:4px 0 0;font-size:0.74rem;max-height:10rem" });

      const actionBtns = (d.healActions || []).map((act) => {
        const b = el(
          "button",
          { type: "button", className: act.kind.startsWith("repair-") || act.kind === "grant-consent" ? "primary wb-btn-sm" : "wb-btn-sm" },
          act.label || act.kind,
        );
        b.addEventListener("click", async () => {
          const orig = b.textContent;
          b.disabled = true;
          b.textContent = "Working...";
          try {
            const out = await runDiagHealAction(d, act);
            if (out) {
              healOutPre.hidden = false;
              healOutPre.textContent = out.message || JSON.stringify(out, null, 2);
            }
          } catch (err) {
            healOutPre.hidden = false;
            healOutPre.textContent = `Heal failed: ${err?.message || err}`;
          } finally {
            b.disabled = false;
            b.textContent = orig;
          }
        });
        return b;
      });

      const askAiBtn = el("button", { type: "button", className: "primary wb-btn-sm" }, "Ask AI to Fix");
      askAiBtn.addEventListener("click", () => askAiToFixDiagnostic(d));

      return el(
        "div",
        { className: `diag-card ${sevCls}` },
        el(
          "div",
          { className: "diag-card-head" },
          el(
            "div",
            { className: "inline", style: "flex-wrap:wrap;gap:5px" },
            el("span", { className: sevBadgeCls }, d.code || d.category),
            el("span", { className: "badge" }, d.source),
            d.page ? el("span", { className: "badge" }, d.page) : null,
            d.count > 1 ? el("span", { className: "badge" }, `x${d.count}`) : null,
          ),
          el("span", { className: "muted", style: "font-size:0.72rem;font-variant-numeric:tabular-nums" }, fmtTime(d.lastSeenAt || d.ts)),
        ),
        el("div", { className: "diag-card-msg" }, d.message),
        el("div", { className: "diag-card-desc" }, d.diagnosis),
        d.suggestedFixes?.length
          ? el("ul", { className: "diag-fix-list" }, ...d.suggestedFixes.map((f) => el("li", {}, f)))
          : null,
        el("div", { className: "diag-card-actions" }, askAiBtn, ...actionBtns),
        healOutPre,
      );
    });

    diagPanel.replaceChildren(toolbar, summaryGrid, el("div", { className: "diag-list" }, ...cards));
  }

  async function runAiAssistRequest({ task = aiTaskSel.value, prompt = aiPromptInput.value, diagnosticId = "", diagnostic = null } = {}) {
    const cleanPrompt = String(prompt || "").trim();
    if (!cleanPrompt && !diagnosticId && !diagnostic) {
      aiStatusBadge.textContent = "Enter prompt";
      aiStatusBadge.className = "badge warn";
      aiPromptInput.focus();
      return;
    }
    aiSubmitBtn.disabled = true;
    aiSubmitBtn.classList.add("btn-busy");
    aiStatusBadge.textContent = "Synthesizing...";
    aiStatusBadge.className = "badge warn";
    try {
      const res = await fetch("/api/ai-assist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          task,
          prompt: cleanPrompt,
          page: normalizePath(location.pathname),
          diagnosticId,
          diagnostic,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      aiStatusBadge.textContent = `${data.task} (${data.provider || "mock"})`;
      aiStatusBadge.className = "badge ok";

      const resultChildren = [
        el("div", { className: "row", style: "margin:0;justify-content:space-between" }, el("strong", {}, `Task: ${data.task}`), el("span", { className: "badge" }, data.model || data.provider || "mock")),
        el("div", { style: "font-weight:600" }, data.summary || ""),
        data.rootCause ? el("div", { className: "muted", style: "font-size:0.78rem" }, data.rootCause) : null,
      ];

      if (Array.isArray(data.steps) && data.steps.length) {
        resultChildren.push(
          el("ul", { className: "diag-fix-list" }, ...data.steps.map((st) => el("li", {}, st))),
        );
      }

      if (data.code) {
        const copySnippetBtn = el("button", { type: "button", className: "wb-btn-sm" }, "Copy Snippet");
        copySnippetBtn.addEventListener("click", () => {
          navigator.clipboard?.writeText(data.code).then(() => {
            copySnippetBtn.textContent = "Copied";
            setTimeout(() => { copySnippetBtn.textContent = "Copy Snippet"; }, 1200);
          }).catch(() => {});
        });
        resultChildren.push(
          el("pre", { className: "code-block", style: "max-height:13rem;margin:0" }, data.code),
          el("div", { className: "studio-actions" }, copySnippetBtn),
        );
      }

      const actionsRow = [];
      if (data.studioImport) {
        const studioOpenBtn = el("button", { type: "button", className: "primary wb-btn-sm" }, "Open in WebIDL Studio ->");
        studioOpenBtn.addEventListener("click", () => {
          try {
            sessionStorage.setItem("wb-studio-import", JSON.stringify(data.studioImport));
            location.assign("/idl-studio.html?import=session");
          } catch {}
        });
        actionsRow.push(studioOpenBtn);
      }
      if (data.openUrl && !data.studioImport) {
        actionsRow.push(
          el("a", { className: "pill-link primary-pill", href: data.openUrl, "data-wb-nav": "true" }, "Open Target Tool ->"),
        );
      }
      if (data.followUp?.kind === "open-url") {
        actionsRow.push(
          el("a", { className: "pill-link", href: data.followUp.href, "data-wb-nav": "true" }, data.followUp.label || "Open Tool ->"),
        );
      } else if (data.followUp?.kind === "heal") {
        const healBtn = el("button", { type: "button", className: "primary wb-btn-sm" }, data.followUp.label || "Apply Fix");
        healBtn.addEventListener("click", async () => {
          healBtn.disabled = true;
          await runDiagHealAction({ id: diagnosticId, origin: data.followUp.origin, transport: data.followUp.transport }, data.followUp);
          healBtn.textContent = "Applied";
        });
        actionsRow.push(healBtn);
      }
      if (actionsRow.length) {
        resultChildren.push(el("div", { className: "studio-actions" }, ...actionsRow));
      }

      aiResultBox.replaceChildren(...resultChildren);
      aiResultBox.hidden = false;
    } catch (err) {
      aiStatusBadge.textContent = "Failed";
      aiStatusBadge.className = "badge err";
      aiResultBox.replaceChildren(el("div", { className: "muted" }, `AI Assist error: ${err?.message || err}`));
      aiResultBox.hidden = false;
    } finally {
      aiSubmitBtn.disabled = false;
      aiSubmitBtn.classList.remove("btn-busy");
    }
  }

  function askAiToFixDiagnostic(diag) {
    openInspector("ai");
    aiTaskSel.value = "diagnose-fix";
    aiPromptInput.value = `Analyze and fix ${diag.code || diag.category} on ${diag.page || location.pathname}: ${diag.message}`;
    runAiAssistRequest({ task: "diagnose-fix", prompt: aiPromptInput.value, diagnosticId: diag.id, diagnostic: diag });
  }

  aiSubmitBtn.addEventListener("click", () => runAiAssistRequest());
  aiClearBtn.addEventListener("click", () => {
    aiPromptInput.value = "";
    aiResultBox.hidden = true;
    aiResultBox.replaceChildren();
    aiStatusBadge.textContent = "Ready";
    aiStatusBadge.className = "badge";
  });
  aiPromptInput.addEventListener("keydown", (ev) => {
    if (ev.isComposing || ev.keyCode === 229) return;
    if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
      ev.preventDefault();
      runAiAssistRequest();
    }
  });

  installTelemetryObserver({
    onEvent() {
      if (inspectorOpen && activeInspectorTab === "diagnostics") {
        setTimeout(() => refreshDiagnostics(), 150);
      }
    },
  });

  function syncInspectorUi() {
    inspectorEl.hidden = !inspectorOpen;
    streamPanel.hidden = activeInspectorTab !== "stream";
    codePanel.hidden = activeInspectorTab !== "code";
    provPanel.hidden = activeInspectorTab !== "provenance";
    diagPanel.hidden = activeInspectorTab !== "diagnostics";
    aiPanel.hidden = activeInspectorTab !== "ai";

    tabBtnStream.classList.toggle("is-active", activeInspectorTab === "stream");
    tabBtnStream.setAttribute("aria-selected", String(activeInspectorTab === "stream"));
    tabBtnCode.classList.toggle("is-active", activeInspectorTab === "code");
    tabBtnCode.setAttribute("aria-selected", String(activeInspectorTab === "code"));
    tabBtnProv.classList.toggle("is-active", activeInspectorTab === "provenance");
    tabBtnProv.setAttribute("aria-selected", String(activeInspectorTab === "provenance"));
    tabBtnDiag.classList.toggle("is-active", activeInspectorTab === "diagnostics");
    tabBtnDiag.setAttribute("aria-selected", String(activeInspectorTab === "diagnostics"));
    tabBtnAi.classList.toggle("is-active", activeInspectorTab === "ai");
    tabBtnAi.setAttribute("aria-selected", String(activeInspectorTab === "ai"));

    btnToggleStream.classList.toggle("is-active", inspectorOpen && activeInspectorTab === "stream");
    btnToggleCode.classList.toggle("is-active", inspectorOpen && activeInspectorTab === "code");
    btnToggleProv.classList.toggle("is-active", inspectorOpen && activeInspectorTab === "provenance");
    btnToggleDiag.classList.toggle("is-active", inspectorOpen && activeInspectorTab === "diagnostics");
    btnToggleAi.classList.toggle("is-active", inspectorOpen && activeInspectorTab === "ai");

    stripWatchBtn.textContent = inspectorOpen && activeInspectorTab === "stream" ? "Hide Stream" : "Watch Stream";

    if (inspectorOpen && activeInspectorTab === "code") {
      ensureSourceLoaded();
    }
    if (inspectorOpen && activeInspectorTab === "provenance") {
      renderProvenance();
    }
    if (inspectorOpen && activeInspectorTab === "diagnostics") {
      if (diagPanelDirty) renderDiagnosticsPanel();
      refreshDiagnostics();
    }
    syncScrim();
  }

  function openInspector(tab = "stream") {
    activeInspectorTab = tab;
    inspectorOpen = true;
    syncInspectorUi();
  }

  function closeInspector() {
    inspectorOpen = false;
    syncInspectorUi();
  }

  function toggleInspector(tab) {
    if (inspectorOpen && activeInspectorTab === tab) {
      closeInspector();
    } else {
      openInspector(tab);
    }
  }

  btnToggleStream.addEventListener("click", () => toggleInspector("stream"));
  btnToggleCode.addEventListener("click", () => toggleInspector("code"));
  btnToggleProv.addEventListener("click", () => toggleInspector("provenance"));
  btnToggleDiag.addEventListener("click", () => toggleInspector("diagnostics"));
  btnToggleAi.addEventListener("click", () => toggleInspector("ai"));
  tabBtnStream.addEventListener("click", () => openInspector("stream"));
  tabBtnCode.addEventListener("click", () => openInspector("code"));
  tabBtnProv.addEventListener("click", () => openInspector("provenance"));
  tabBtnDiag.addEventListener("click", () => openInspector("diagnostics"));
  tabBtnAi.addEventListener("click", () => openInspector("ai"));
  closeInspBtn.addEventListener("click", closeInspector);

  scrimEl.addEventListener("click", () => {
    if (sidebarOpen) setSidebarOpen(false);
    if (inspectorOpen && window.innerWidth < 1280) closeInspector();
  });

  if (!SUPPORTS_POPOVER) {
    document.addEventListener("click", (ev) => {
      if (modelPopoverOpen && !modelWrap.contains(ev.target)) {
        setModelPopoverOpen(false);
      }
      if (permPopoverOpen && !permWrap.contains(ev.target)) {
        setPermPopoverOpen(false);
      }
    });
  }

  document.addEventListener("keydown", (ev) => {
    if (ev.isComposing || ev.keyCode === 229) return;
    if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === "b") {
      ev.preventDefault();
      if (isMobileViewport()) {
        setSidebarOpen(!sidebarOpen);
      } else {
        setSidebarCollapsed(!sidebarCollapsed);
      }
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
      ev.preventDefault();
      openInspector("ai");
      setTimeout(() => aiPromptInput.focus(), 20);
      return;
    }
    if (ev.key === "Escape") {
      if (modelPopoverOpen || permPopoverOpen) {
        if (!SUPPORTS_POPOVER) {
          if (modelPopoverOpen) setModelPopoverOpen(false);
          if (permPopoverOpen) setPermPopoverOpen(false);
        }
        return;
      }
      if (sidebarOpen) setSidebarOpen(false);
      if (inspectorOpen && window.innerWidth < 1280) closeInspector();
    }
  });

  window.addEventListener("resize", () => {
    syncScrim();
    syncSidebarAria();
  });

  // =========================================================================
  // 4. Instant Click Feedback & Non-Stalling Eager Navigation
  // =========================================================================

  let activeNavController = null;

  function markLinkNavigating(targetPath, clickedAnchor) {
    for (const entry of sidebarLinkIndex) {
      entry.link.classList.remove("is-active", "is-navigating");
      entry.link.removeAttribute("aria-current");
      entry.link.removeAttribute("aria-busy");
    }
    for (const seg of topbarEl.querySelectorAll(".wb-seg-link")) {
      seg.classList.remove("is-active", "is-navigating");
      seg.removeAttribute("aria-current");
      seg.removeAttribute("aria-busy");
    }

    const targetRoute = resolveRoute(targetPath);
    for (const entry of sidebarLinkIndex) {
      const exact = entry.href === targetPath;
      const sameGroupParent = entry.isParent && targetRoute.item && entry.item.id === targetRoute.item.id;
      if (exact || sameGroupParent) {
        entry.link.classList.add("is-navigating");
        entry.link.setAttribute("aria-busy", "true");
      }
    }
    if (clickedAnchor) {
      clickedAnchor.classList.add("is-navigating");
      clickedAnchor.setAttribute("aria-busy", "true");
    }

    navigatingLabel = `Opening ${targetRoute.title}...`;
    navStatusText.textContent = navigatingLabel;
    navStatusEl.hidden = false;
    renderStatusStrip();
    return targetRoute;
  }

  document.addEventListener("click", async (ev) => {
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) {
      return;
    }
    const anchor = ev.target instanceof Element ? ev.target.closest("a[href]") : null;
    if (!anchor) return;
    if (anchor.target && anchor.target !== "_self") return;
    if (anchor.hasAttribute("download")) return;
    if (!anchor.hasAttribute("data-wb-nav") && !anchor.closest(".wb-sidebar, .wb-topbar, [data-wb-nav]")) {
      return;
    }

    let url;
    try {
      url = new URL(anchor.href, location.origin);
    } catch {
      return;
    }
    if (url.origin !== location.origin) return;
    if (url.pathname === location.pathname && url.search === location.search && url.hash) {
      return;
    }

    const targetPath = normalizePath(url.pathname);
    const targetFull = `${targetPath}${url.search}${url.hash}`;

    // Non-eager pages need zero pre-navigation interception — let the browser perform native MPA navigation + View Transitions
    if (!EAGER_SYNTH_PAGES.has(targetPath)) {
      return;
    }

    ev.preventDefault();

    if (activeNavController) {
      activeNavController.abort();
    }
    const ctrl = new AbortController();
    activeNavController = ctrl;
    const timeoutId = setTimeout(() => ctrl.abort(), 150);

    let needsSynthesis = false;
    try {
      const res = await fetch(`/api/nav-status?page=${encodeURIComponent(targetPath)}`, {
        signal: ctrl.signal,
        cache: "no-store",
      });
      if (res.ok) {
        const data = await res.json();
        needsSynthesis = Boolean(data?.needsSynthesis);
      }
    } catch {
      needsSynthesis = false;
    } finally {
      clearTimeout(timeoutId);
      if (activeNavController === ctrl) activeNavController = null;
    }

    if (needsSynthesis) {
      if (sidebarOpen) setSidebarOpen(false);
      if (modelPopoverOpen) setModelPopoverOpen(false);
      if (permPopoverOpen) setPermPopoverOpen(false);
      const targetRoute = markLinkNavigating(targetPath, anchor);
      navigatingLabel = `Synthesizing ${targetRoute.title}...`;
      navStatusText.textContent = navigatingLabel;
      renderStatusStrip();
      window.location.assign(`/loading.html?target=${encodeURIComponent(targetFull)}`);
    } else {
      window.location.assign(targetFull);
    }
  });

  // =========================================================================
  // 5. Runtime Model Config (/api/config)
  // =========================================================================

  let configData = null;

  function syncSpeedPresetState() {
    const provider = providerSel.value;
    const providerPresets = SPEED_PRESETS[provider];
    speedPresetField.hidden = !providerPresets;
    reasoningField.hidden = provider === "mock";
    if (!providerPresets) return;

    const activeModel = modelSel.value === "__custom__" ? customInput.value.trim() : modelSel.value;
    const activeReasoning = reasoningSel.value || "auto";
    const activeGoogleApi = googleApiSel.value || "interactions";

    for (const [key, btn] of speedPresetButtons.entries()) {
      const preset = providerPresets[key];
      const matches = Boolean(
        preset &&
          preset.model === activeModel &&
          preset.reasoning === activeReasoning &&
          (!preset.googleApi || preset.googleApi === activeGoogleApi),
      );
      btn.classList.toggle("is-active", matches);
      btn.setAttribute("aria-pressed", String(matches));
    }
  }

  for (const [key, btn] of speedPresetButtons.entries()) {
    btn.addEventListener("click", () => {
      const provider = providerSel.value;
      const preset = SPEED_PRESETS[provider]?.[key];
      if (!preset) return;
      populateModels(provider, preset.model);
      if (provider === "google" && preset.googleApi) {
        googleApiSel.value = preset.googleApi;
      }
      if (preset.reasoning) {
        reasoningSel.value = preset.reasoning;
      }
      syncSpeedPresetState();
    });
  }

  function populateModels(provider, selectedModel) {
    const entry = configData?.catalog?.[provider];
    const models = entry?.models || [];
    const prefix = SUPPORTS_BASE_SELECT ? [makeSelectTrigger()] : [];
    modelSel.replaceChildren(
      ...prefix,
      ...models.map((m) =>
        makeRichSelectOption({
          value: m.id,
          title: m.id,
          badge: m.alias || "",
          desc: m.label || m.description || (m.alias ? `Alias: ${m.alias}` : ""),
          mono: true,
        }),
      ),
      makeRichSelectOption({
        value: "__custom__",
        title: "Custom model ID...",
        desc: "Enter any provider-specific model identifier",
      }),
    );
    const known = models.some((m) => m.id === selectedModel);
    if (known) {
      modelSel.value = selectedModel;
      customInput.hidden = true;
    } else if (selectedModel) {
      modelSel.value = "__custom__";
      customInput.value = selectedModel;
      customInput.hidden = false;
    } else if (entry?.defaultModel) {
      modelSel.value = entry.defaultModel;
      customInput.hidden = true;
    }
    googleApiField.hidden = provider !== "google";
    syncSpeedPresetState();
  }

  function updateModelBadge(resolved, useCache, reasoning = "auto") {
    const apiSuffix = resolved.googleApi ? ` (${resolved.googleApi})` : "";
    const rVal = String(reasoning || "auto").toLowerCase();
    const reasoningSuffix = resolved.provider !== "mock" && rVal && rVal !== "auto" ? ` · ${rVal}` : "";
    const cacheSuffix = useCache ? "" : " · no-cache";
    modelStatusBadge.textContent = `${resolved.provider}/${resolved.model}${apiSuffix}${reasoningSuffix}`;
    modelStatusBadge.title = modelStatusBadge.textContent;
    modelStatusBadge.className = resolved.provider === "mock" ? "badge warn" : "badge ok";
    modelTriggerText.textContent = `${resolved.provider}/${resolved.model}`;
    modelTriggerBtn.title = `Active synthesis model: ${resolved.provider}/${resolved.model}${apiSuffix}${reasoningSuffix}${cacheSuffix}`;
    modelDot.className = `wb-dot ${resolved.provider === "mock" ? "warn" : "ok"}`;
  }

  async function initModelConfig() {
    try {
      const res = await fetch("/api/config", { cache: "no-store" });
      configData = await res.json();
      const { catalog = {}, envProviders = {}, resolved = {}, current = {} } = configData;

      const providerPrefix = SUPPORTS_BASE_SELECT ? [makeSelectTrigger()] : [];
      providerSel.replaceChildren(
        ...providerPrefix,
        ...Object.entries(catalog).map(([key, cfg]) => {
          const needsKey = Boolean(cfg.envKeys?.length);
          const hasKey = needsKey && Boolean(envProviders[key]);
          const badge = !needsKey ? "Offline" : hasKey ? "Key set" : "No key";
          const badgeKind = !needsKey || hasKey ? "ok" : "warn";
          const desc = needsKey
            ? `Env: ${cfg.envKeys.join(" / ")}`
            : "Deterministic offline synthesizer (zero API calls)";
          return makeRichSelectOption({
            value: key,
            title: key,
            badge,
            badgeKind,
            desc,
            mono: true,
          });
        }),
      );

      providerSel.value = resolved.provider || "mock";
      googleApiSel.value = resolved.googleApi || "interactions";
      reasoningSel.value = current.reasoning || "auto";
      populateModels(providerSel.value, resolved.model);
      cacheChk.checked = current.useCache !== false;
      updateModelBadge(resolved, cacheChk.checked, reasoningSel.value);
    } catch {
      modelStatusBadge.textContent = "Server offline";
      modelStatusBadge.className = "badge";
      modelTriggerText.textContent = "Offline (static)";
      modelDot.className = "wb-dot";
      btnApply.disabled = true;
      btnReload.disabled = true;
    }
  }

  providerSel.addEventListener("change", () => {
    const p = providerSel.value;
    const def = configData?.catalog?.[p]?.defaultModel || "";
    populateModels(p, def);
  });

  modelSel.addEventListener("change", () => {
    customInput.hidden = modelSel.value !== "__custom__";
    if (!customInput.hidden) customInput.focus();
    syncSpeedPresetState();
  });

  customInput.addEventListener("input", syncSpeedPresetState);
  googleApiSel.addEventListener("change", syncSpeedPresetState);
  reasoningSel.addEventListener("change", syncSpeedPresetState);

  async function applyModelConfig({ reload = false } = {}) {
    const provider = providerSel.value;
    const model = modelSel.value === "__custom__" ? customInput.value.trim() : modelSel.value;
    const reasoning = provider === "mock" ? undefined : reasoningSel.value || "auto";
    const payload = {
      provider,
      model: model || undefined,
      googleApi: provider === "google" ? googleApiSel.value : undefined,
      reasoning,
      useCache: cacheChk.checked,
    };
    try {
      const r = await fetch("/api/config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const out = await r.json();
      if (!r.ok || !out.ok) {
        modelStatusBadge.textContent = out.error || "Update failed";
        modelStatusBadge.className = "badge err";
        modelDot.className = "wb-dot err";
        return;
      }
      if (window.api && typeof window.api.__reset === "function") {
        window.api.__reset();
      }
      updateModelBadge(out.resolved, payload.useCache, out.current?.reasoning || reasoning || "auto");
      syncSpeedPresetState();
      if (reload) {
        location.reload();
      } else {
        setModelPopoverOpen(false);
      }
    } catch {
      modelStatusBadge.textContent = "Request failed";
      modelStatusBadge.className = "badge err";
    }
  }

  function scheduleIdle(fn) {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => fn(), { timeout: 250 });
    } else {
      setTimeout(fn, 80);
    }
  }

  btnApply.addEventListener("click", () => applyModelConfig({ reload: false }));
  btnReload.addEventListener("click", () => applyModelConfig({ reload: true }));
  scheduleIdle(() => {
    initModelConfig();
    refreshPermissions();
  });

  // =========================================================================
  // 6. Live SSE Activity Stream (/api/events), Status Strip, Consent Banner
  // =========================================================================

  const streamViews = [inspectorStreamView];
  const connectedCallbacks = [];
  if (typeof options.onStreamConnected === "function") {
    connectedCallbacks.push(options.onStreamConnected);
  }

  const streamState = {
    connected: false,
    jobsById: new Map(),
    jobOrder: [],
    selectedJobId: null,
    pendingConsents: [],
    rpcEvents: [],
    upsertJob(job) {
      if (!job?.jobId) return null;
      const prev = this.jobsById.get(job.jobId) || {};
      const merged = { ...prev, ...job };
      this.jobsById.set(job.jobId, merged);
      this.jobOrder = [job.jobId, ...this.jobOrder.filter((id) => id !== job.jobId)].slice(0, 12);
      return merged;
    },
    pushRpcEvent(evt) {
      if (!evt) return;
      this.rpcEvents.unshift({ ts: Date.now(), ...evt });
      if (this.rpcEvents.length > 40) this.rpcEvents.length = 40;
    },
    currentJob() {
      for (const id of this.jobOrder) {
        const j = this.jobsById.get(id);
        if (j?.status === "running") return j;
      }
      if (this.selectedJobId && this.jobsById.has(this.selectedJobId)) {
        return this.jobsById.get(this.selectedJobId);
      }
      return this.jobOrder.length ? this.jobsById.get(this.jobOrder[0]) : null;
    },
  };

  let timerHandle = null;

  let lastConsentKey = "";

  function renderConsentBanner() {
    if (!streamState.pendingConsents.length) {
      consentBarEl.hidden = true;
      consentBarEl.classList.remove("wb-consent-flash");
      lastConsentKey = "";
      return;
    }
    const first = streamState.pendingConsents[0];
    const key = `${first.origin}|${first.transport}`;
    consentBarEl.hidden = false;
    consentBarMsg.replaceChildren(
      el("span", { className: "badge warn" }, "Consent Needed"),
      el("span", {}, `Allow ${first.origin} to access host transport `),
      el("code", {}, first.transport),
      el("span", {}, "?"),
    );
    if (key !== lastConsentKey) {
      lastConsentKey = key;
      consentBarEl.classList.remove("wb-consent-flash");
      void consentBarEl.offsetWidth;
      consentBarEl.classList.add("wb-consent-flash");
      const rect = consentBarEl.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight) {
        consentBarEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
      window.dispatchEvent(new CustomEvent("wb-consent-pending", { detail: first }));
    }
  }

  function renderStatusStrip() {
    const job = streamState.currentJob();
    const running = job?.status === "running";
    const hasConsent = streamState.pendingConsents.length > 0;

    // Avoid duplicate amber "Consent Needed" banners when .wb-consent-bar is showing the interactive prompt
    statusStripEl.hidden = Boolean(hasConsent && !running && !navigatingLabel);
    statusStripEl.classList.toggle("is-running", Boolean(running || navigatingLabel));
    statusStripEl.classList.remove("is-consent");

    const pipeline = getJobPipeline(job);
    if (navigatingLabel) {
      stripPill.textContent = "Navigating";
      stripPill.className = "badge warn";
      stripDesc.textContent = navigatingLabel;
    } else if (running) {
      const isVerify = job.stage === "verify" || job.stage === "audit";
      stripPill.textContent = isVerify ? "Verifying" : "Synthesizing";
      stripPill.className = "badge warn";
      stripDesc.textContent = `${job.mount || job.kind} · ${job.message || job.stage} (${fmtElapsed(Date.now() - (job.startedAt || Date.now()))})`;
    } else if (job?.status === "error") {
      stripPill.textContent = "Error";
      stripPill.className = "badge err";
      stripDesc.textContent = `${job.mount || job.kind}: ${job.message || "Synthesis failed"}`;
    } else if (job) {
      stripPill.textContent = "Ready";
      stripPill.className = "badge ok";
      stripDesc.textContent = `${job.mount || job.kind} ${job.cached ? "loaded from cache" : pipeline.doneVerb} (${fmtElapsed(job.durationMs)})`;
    } else {
      const idleReady = streamState.connected || ssrHydrated;
      stripPill.textContent = "Idle";
      stripPill.className = idleReady ? "badge ok" : "badge";
      stripDesc.textContent = idleReady
        ? "Runtime ready — trigger a demo, WebIDL synthesis, or window.api.* call."
        : "Connecting to runtime activity stream...";
    }

    const activeIdx = job ? (pipeline.stageToStep[job.stage] ?? 0) : -1;
    stripMicroSteps.replaceChildren(
      ...pipeline.microSteps.map((lbl, idx) =>
        el("span", { className: getStepPillClass("wb-micro-step", { job, running, idx, activeIdx }) }, lbl),
      ),
    );
  }

  function syncTopbarStreamButton() {
    const job = streamState.currentJob();
    const running = job?.status === "running";
    const hasConsent = streamState.pendingConsents.length > 0;

    if (hasConsent) {
      streamToggleDot.className = "wb-dot warn";
      streamToggleLabel.textContent = "Consent!";
      streamToggleTimer.hidden = true;
      streamToggleTimer.textContent = "";
      btnToggleStream.classList.add("is-live");
      btnToggleStream.classList.remove("has-timer");
    } else if (running) {
      streamToggleDot.className = "wb-dot warn";
      streamToggleLabel.textContent = String(job.stage || "running");
      streamToggleTimer.hidden = false;
      streamToggleTimer.textContent = fmtElapsed(Date.now() - (job.startedAt || Date.now()));
      btnToggleStream.classList.add("is-live", "has-timer");
    } else {
      streamToggleDot.className = streamState.connected ? "wb-dot ok" : "wb-dot";
      streamToggleLabel.textContent = "Stream";
      streamToggleTimer.hidden = true;
      streamToggleTimer.textContent = "";
      btnToggleStream.classList.remove("is-live", "has-timer");
    }
  }

  function syncTimer() {
    const running = streamState.jobOrder.some((id) => streamState.jobsById.get(id)?.status === "running");
    if (running && !timerHandle) {
      timerHandle = setInterval(() => {
        const j = streamState.currentJob();
        if (j?.status === "running") {
          for (const view of streamViews) view.updateTimer(j);
          syncTopbarStreamButton();
          renderStatusStrip();
        }
      }, 100);
    } else if (!running && timerHandle) {
      clearInterval(timerHandle);
      timerHandle = null;
    }
  }

  function renderAllStreamViews() {
    const onSelectJob = (id) => {
      streamState.selectedJobId = id;
      renderAllStreamViews();
    };
    for (const view of streamViews) {
      view.render(streamState, onSelectJob);
    }
    syncTopbarStreamButton();
    renderConsentBanner();
    renderStatusStrip();
    renderFlowRail();
    syncTimer();
  }

  let pendingStreamRaf = 0;
  function scheduleStreamRender() {
    if (pendingStreamRaf) return;
    if (typeof requestAnimationFrame === "function") {
      pendingStreamRaf = requestAnimationFrame(() => {
        pendingStreamRaf = 0;
        renderAllStreamViews();
      });
    } else {
      renderAllStreamViews();
    }
  }

  function isOutgoingEagerJob(job) {
    if (!job || job.kind !== "eager-spec" || !job.url) return false;
    try {
      const u = new URL(job.url, location.origin);
      return u.origin === location.origin && normalizePath(u.pathname) !== normalizePath(location.pathname);
    } catch {
      return false;
    }
  }

  function isExternalOriginJob(job) {
    if (!job?.url) return false;
    try {
      return new URL(job.url, location.origin).origin !== location.origin;
    } catch {
      return false;
    }
  }

  const autoOpenedJobs = new Set();
  function maybeAutoOpenStream(jobId = null, { onStart = false } = {}) {
    if (isLoadingPage) return;
    const job = jobId ? streamState.jobsById.get(jobId) : null;
    if (isOutgoingEagerJob(job)) return;
    if (onStart && !isExternalOriginJob(job) && !navigator.userActivation?.isActive) {
      return;
    }
    if (jobId) {
      if (autoOpenedJobs.has(jobId)) return;
      autoOpenedJobs.add(jobId);
      if (autoOpenedJobs.size > 50) {
        const oldest = autoOpenedJobs.values().next().value;
        if (oldest) autoOpenedJobs.delete(oldest);
      }
    }
    openInspector("stream");
  }

  function mountExternalHud(containerSelector, onConnectedCb) {
    const host = typeof containerSelector === "string"
      ? document.querySelector(containerSelector)
      : containerSelector;
    if (typeof onConnectedCb === "function") {
      if (streamState.connected) {
        onConnectedCb();
      } else {
        connectedCallbacks.push(onConnectedCb);
      }
    }
    if (!host) return null;
    const extView = createLiveStreamView({ compact: false, includeRpcTimeline: false });
    host.replaceChildren(extView.root);
    streamViews.push(extView);
    renderAllStreamViews();
    return extView.root;
  }

  if (options.loadingHudContainer) {
    mountExternalHud(options.loadingHudContainer);
  }

  let es = null;
  let notifiedConnected = false;
  function notifyConnectedOnce() {
    if (notifiedConnected) return;
    notifiedConnected = true;
    while (connectedCallbacks.length) {
      const fn = connectedCallbacks.shift();
      try { fn?.(); } catch {}
    }
  }

  try {
    es = new EventSource("/api/events");
    es.addEventListener("open", () => {
      streamState.connected = true;
      renderAllStreamViews();
      notifyConnectedOnce();
    });
    es.addEventListener("snapshot", (ev) => {
      try {
        const snap = JSON.parse(ev.data);
        streamState.connected = true;
        streamState.pendingConsents = Array.isArray(snap.pendingConsents) ? snap.pendingConsents : [];
        if (snap.diagnosticsSummary) {
          diagSnapshot.summary = snap.diagnosticsSummary;
          updateDiagBadge(snap.diagnosticsSummary);
        }
        const rawTransportEvents = Array.isArray(snap.transportEvents)
          ? snap.transportEvents
          : Array.isArray(snap.recentTransportEvents)
            ? snap.recentTransportEvents
            : null;
        if (rawTransportEvents) {
          streamState.rpcEvents = [...rawTransportEvents].reverse().slice(0, 40);
        }
        const ordered = [...(snap.recentJobs || [])].reverse();
        for (const j of ordered) streamState.upsertJob(j);
        for (const j of snap.activeJobs || []) streamState.upsertJob(j);
        renderAllStreamViews();
      } catch {}
    });
    es.addEventListener("activity", (ev) => {
      try {
        const evt = JSON.parse(ev.data);
        let highFrequencyDelta = false;
        if (evt.type === "job:start" && evt.job) {
          streamState.upsertJob(evt.job);
          streamState.selectedJobId = evt.job.jobId;
          if (evt.job.kind !== "lazy-proxy-shell") maybeAutoOpenStream(evt.job.jobId, { onStart: true });
        } else if (evt.type === "job:stage") {
          const j = streamState.jobsById.get(evt.jobId);
          if (j) {
            j.stage = evt.stage;
            j.message = evt.message;
            if (evt.stage === "llm-connect" || evt.stage === "streaming") maybeAutoOpenStream(evt.jobId);
          }
        } else if (evt.type === "job:attempt") {
          const j = streamState.jobsById.get(evt.jobId);
          if (j) {
            j.attempt = evt.attempt;
            j.maxAttempts = evt.maxAttempts;
            j.code = "";
            j.codeChars = 0;
          }
        } else if (evt.type === "job:plan") {
          const j = streamState.jobsById.get(evt.jobId);
          if (j) j.plan = evt.plan;
        } else if (evt.type === "job:reasoning-delta") {
          highFrequencyDelta = true;
          const j = streamState.jobsById.get(evt.jobId);
          if (j) {
            j.reasoningChars = evt.totalChars;
            j.reasoningTail = evt.tail || `${j.reasoningTail || ""}${evt.delta}`.slice(-1500);
          }
        } else if (evt.type === "job:code-delta") {
          highFrequencyDelta = true;
          const j = streamState.jobsById.get(evt.jobId);
          if (j) {
            j.codeChars = evt.totalChars;
            j.code = `${j.code || ""}${evt.delta}`.slice(0, 65536);
            maybeAutoOpenStream(evt.jobId);
          }
        } else if (evt.type === "job:verify") {
          const j = streamState.jobsById.get(evt.jobId);
          if (j) j.verification = evt.verification;
        } else if (evt.type === "job:complete") {
          const j = streamState.jobsById.get(evt.jobId);
          if (j) {
            j.status = evt.status;
            j.stage = evt.status;
            j.cached = Boolean(evt.cached);
            j.durationMs = evt.durationMs;
            if (evt.code) j.code = evt.code;
            if (evt.verification) j.verification = evt.verification;
            if (evt.message) j.message = evt.message;
            else if (evt.error) j.message = evt.error;
            if (j.kind === "host-transport" && evt.status === "complete") {
              sourceDirty = true;
              if (inspectorOpen && activeInspectorTab === "code") {
                ensureSourceLoaded({ force: true });
              }
            }
          }
        } else if (evt.type === "transport:event") {
          const inner = evt.event || evt;
          const kind = inner?.kind || evt.kind || "";
          if (Array.isArray(evt.pendingConsents)) {
            streamState.pendingConsents = evt.pendingConsents;
          } else if (kind === "consent-cancelled" || kind === "consent-granted" || kind === "consent-denied") {
            streamState.pendingConsents = streamState.pendingConsents.filter(
              (p) => !(p.origin === inner?.origin && p.transport === inner?.transport),
            );
          }
          streamState.pushRpcEvent(inner);
          if (kind !== "consent-cancelled" && streamState.pendingConsents.length) {
            maybeAutoOpenStream();
          }
          if (kind === "consent-cancelled" || kind.includes("consent") || kind.includes("auto-consent")) {
            refreshPermissions();
          }
        } else if (evt.type === "diagnostic:event") {
          if (evt.summary) {
            diagSnapshot.summary = evt.summary;
            updateDiagBadge(evt.summary);
          }
          if (inspectorOpen && activeInspectorTab === "diagnostics") {
            refreshDiagnostics();
          }
        }
        if (highFrequencyDelta) {
          scheduleStreamRender();
        } else {
          renderAllStreamViews();
        }
        window.dispatchEvent(new CustomEvent("wb-activity-event", { detail: evt }));
      } catch {}
    });
    es.addEventListener("error", () => {
      notifyConnectedOnce();
    });
    window.addEventListener(
      "pagehide",
      () => {
        es?.close();
        if (timerHandle) clearInterval(timerHandle);
        if (pendingStreamRaf && typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(pendingStreamRaf);
          pendingStreamRaf = 0;
        }
      },
      { once: true },
    );
  } catch {
    notifyConnectedOnce();
  }

  window.addEventListener("spec-materialized", () => {
    renderProvenance();
    sourceDirty = true;
    if (inspectorOpen && activeInspectorTab === "code") {
      ensureSourceLoaded({ force: true });
    } else if (sourcePayload) {
      renderCodeTab();
    }
  });
  window.addEventListener("api-discovered", () => {
    renderProvenance();
    sourceDirty = true;
    if (inspectorOpen && activeInspectorTab === "code") {
      ensureSourceLoaded({ force: true });
    } else if (sourcePayload) {
      renderCodeTab();
    }
  });
  window.addEventListener("api-called", () => {
    renderFlowRail();
  });

  renderProvenance();
  renderAllStreamViews();

  const initialInspectorTab = new URLSearchParams(window.location.search).get("inspector");
  if (["stream", "code", "provenance", "diagnostics", "ai"].includes(initialInspectorTab)) {
    openInspector(initialInspectorTab);
  }

  workbenchInstance = {
    openInspector,
    closeInspector,
    setSidebarCollapsed,
    renderProvenanceStrip: renderProvenance,
    mountExternalHud,
    refreshPermissions,
  };
  return workbenchInstance;
}
