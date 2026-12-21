// Shared Workbench navigation manifest and route resolution.
// Imported by both demos/workbench.js (browser) and src/workbench-ssr.js (Node SSR)
// so sidebar links, flow metadata, and eager-synthesis routing stay in strict lockstep.

export const EAGER_SYNTH_PAGES = new Set([
  "/heart-rate.html",
  "/heart-rate-prose.html",
  "/haptics.html",
  "/thermal.html",
  "/ambient-light.html",
  "/app-workout.html",
  "/app-reader.html",
]);

export const NAV_GROUPS = [
  {
    heading: "Start Here",
    collapsible: false,
    items: [
      { id: "overview", label: "Overview", href: "/", group: "Start Here" },
      { id: "about", label: "How It Works", href: "/about.html", badge: "Start", group: "Start Here" },
      { id: "build", label: "Build", href: "/build.html", badge: "All Modes", group: "Start Here" },
      { id: "docs", label: "Docs & Help", href: "/docs.html", badge: "Docs", group: "Start Here" },
    ],
  },
  {
    heading: "Build New APIs",
    collapsible: true,
    items: [
      { id: "idl-studio", label: "WebIDL Studio", href: "/idl-studio.html", badge: "Studio", group: "Build New APIs" },
      { id: "hf-api-studio", label: "HF Model -> API", href: "/hf-api-studio.html", badge: "HF AI", group: "Build New APIs" },
      { id: "window-api", label: "Live App IDE", href: "/window-api.html", badge: "IDE", group: "Build New APIs" },
      { id: "spec-labs", label: "Spec Labs", href: "/spec-labs.html", badge: "Labs", group: "Build New APIs" },
      { id: "primitive-lab", label: "Primitives & Canvas Lab", href: "/primitive-lab.html", badge: "CSS + JS", group: "Build New APIs" },
      { id: "compare", label: "Compare Formats", href: "/compare-formats.html", group: "Build New APIs" },
    ],
  },
  {
    heading: "Reference Capabilities",
    collapsible: true,
    items: [
      {
        id: "os-capabilities",
        label: "OS Capabilities",
        href: "/os-capabilities.html",
        badge: "14 OS",
        group: "Reference Capabilities",
      },
      {
        id: "transports",
        label: "All Transports",
        href: "/transports.html",
        badge: "18+",
        group: "Reference Capabilities",
      },
      {
        id: "heart-rate",
        label: "Heart Rate (BLE)",
        href: "/heart-rate.html",
        group: "Reference Capabilities",
        variants: [
          { label: "WebIDL", href: "/heart-rate.html" },
          { label: "Prose", href: "/heart-rate-prose.html" },
          { label: "Zero-Spec Proxy", href: "/heart-rate-proxy.html" },
        ],
      },
      {
        id: "haptics",
        label: "Haptics (Taptic)",
        href: "/haptics.html",
        group: "Reference Capabilities",
        variants: [
          { label: "WebIDL", href: "/haptics.html" },
          { label: "Zero-Spec Proxy", href: "/haptics-proxy.html" },
        ],
      },
      {
        id: "thermal",
        label: "Thermal & Battery",
        href: "/thermal.html",
        group: "Reference Capabilities",
        variants: [
          { label: "WebIDL", href: "/thermal.html" },
          { label: "Zero-Spec Proxy", href: "/thermal-proxy.html" },
        ],
      },
      {
        id: "ambient-light",
        label: "Ambient Light",
        href: "/ambient-light.html",
        group: "Reference Capabilities",
        variants: [
          { label: "SRI Spec", href: "/ambient-light.html" },
          { label: "Zero-Spec Proxy", href: "/ambient-light-proxy.html" },
        ],
      },
      {
        id: "compute-pressure",
        label: "Compute Pressure",
        href: "/compute-pressure.html",
        badge: "Lazy Proxy",
        group: "Reference Capabilities",
      },
    ],
  },
  {
    heading: "Real-World Apps",
    collapsible: true,
    items: [
      { id: "app-workout", label: "Workout Coach", href: "/app-workout.html", badge: "BLE+Haptics", group: "Real-World Apps" },
      { id: "app-reader", label: "Focus Reader", href: "/app-reader.html", badge: "Light+DND", group: "Real-World Apps" },
      { id: "app-ai-studio", label: "Local AI Studio", href: "/app-ai-studio.html", badge: "Metal+Vision", group: "Real-World Apps" },
      { id: "app-desk-control", label: "Desk Hub", href: "/app-desk-control.html", badge: "Shell+Bio", group: "Real-World Apps" },
    ],
  },
];

export const PAGE_FLOW_META = {
  "/": { declaration: "Workbench Front Door", loadTiming: "Instant static", transports: "18 built-in + runtime" },
  "/about.html": { declaration: "Architecture Guide", loadTiming: "Instant static", transports: "Two-half security model" },
  "/build.html": { declaration: "All-Modes Capability Builder", loadTiming: "WebIDL + Prose + SRI + Lazy + Proxy", transports: "Pure JS / Built-in / host-*" },
  "/docs.html": { declaration: "Documentation Reference", loadTiming: "Instant static", transports: "Full system guide" },
  "/transports.html": { declaration: "Host Transport Directory", loadTiming: "Reads /api/transports + /api/permissions", transports: "18 built-in + host-*" },
  "/idl-studio.html": { declaration: "Interactive WebIDL", loadTiming: "On-demand 2-half synth", transports: "pure-js / 18 built-in / host-*" },
  "/hf-api-studio.html": { declaration: "HF Model -> WebIDL", loadTiming: "Transformers.js, WebGPU Kernel, or HF Router", transports: "pure-js (WebGPU / WASM) or HF proxy" },
  "/spec-labs.html": { declaration: "Spec Verification Labs", loadTiming: "Server & VM APIs", transports: "Middleware + VM + DevRel" },
  "/primitive-lab.html": { declaration: "CSS / Canvas / Pure-JS", loadTiming: "Instant static + Blob import", transports: "None (pure browser)" },
  "/compare-formats.html": { declaration: "Artifact Provenance", loadTiming: "Reads /api/provenance", transports: "All cached artifacts" },
  "/loading.html": { declaration: "CDP Document Intercept", loadTiming: "Streaming pre-load", transports: "Pending target" },
  "/heart-rate.html": { declaration: "Inline WebIDL", loadTiming: "Eager (CDP Document)", transports: "ble-gatt" },
  "/heart-rate-prose.html": { declaration: "Inline Prose", loadTiming: "Eager (CDP Document)", transports: "ble-gatt" },
  "/heart-rate-proxy.html": { declaration: "Zero-Spec Proxy", loadTiming: "Lazy on first call", transports: "ble-gatt (planned)" },
  "/haptics.html": { declaration: "Inline WebIDL", loadTiming: "Eager (CDP Document)", transports: "macos-haptics" },
  "/haptics-proxy.html": { declaration: "Zero-Spec Proxy", loadTiming: "Lazy on first call", transports: "macos-haptics (planned)" },
  "/thermal.html": { declaration: "Inline WebIDL", loadTiming: "Eager (CDP Document)", transports: "macos-thermal" },
  "/thermal-proxy.html": { declaration: "Zero-Spec Proxy", loadTiming: "Lazy on first call", transports: "macos-thermal (planned)" },
  "/ambient-light.html": { declaration: "External SRI Link", loadTiming: "Eager (SHA-384)", transports: "macos-ambient-light" },
  "/ambient-light-proxy.html": { declaration: "Zero-Spec Proxy", loadTiming: "Lazy on first call", transports: "macos-ambient-light (planned)" },
  "/compute-pressure.html": { declaration: "External <link rel=spec>", loadTiming: "Lazy Proxy trap", transports: "macos-thermal" },
  "/window-api.html": { declaration: "Split-Pane Live App IDE", loadTiming: "Dynamic Proxy + AI Demo Builder", transports: "All registered + host-*" },
  "/os-capabilities.html": { declaration: "Direct RPC + Proxy + Builder", loadTiming: "Instant / Runtime Host Synth", transports: "14 OS (#5-#18) + host-*" },
  "/app-workout.html": { declaration: "Multi-Spec App", loadTiming: "Eager + Lazy Proxy", transports: "ble-gatt + haptics + thermal + audio" },
  "/app-reader.html": { declaration: "Multi-Spec SRI App", loadTiming: "Eager SRI + Proxy", transports: "ambient-light + presence + display + continuity" },
  "/app-ai-studio.html": { declaration: "Zero-Spec App", loadTiming: "Dynamic on invoke", transports: "accelerator + local-ai-vision + file-workspace + thermal" },
  "/app-desk-control.html": { declaration: "Zero-Spec App", loadTiming: "Dynamic on invoke", transports: "desktop-shell + biometrics + security-devices + mdns + app-intents" },
};

export function normalizePath(rawPath) {
  if (!rawPath) return "/";
  const clean = String(rawPath).split("?")[0].split("#")[0].trim();
  if (!clean || clean === "/" || clean === "/index.html" || clean === "index.html") return "/";
  return clean.startsWith("/") ? clean : `/${clean}`;
}

export function resolveRoute(rawPath) {
  const path = normalizePath(rawPath);
  for (const grp of NAV_GROUPS) {
    for (const item of grp.items) {
      if (item.variants) {
        const matchedVariant = item.variants.find((v) => normalizePath(v.href) === path);
        if (matchedVariant) {
          return {
            path,
            group: grp.heading,
            title: item.label,
            item,
            variant: matchedVariant,
          };
        }
      }
      if (normalizePath(item.href) === path) {
        return {
          path,
          group: grp.heading,
          title: item.label,
          item,
          variant: item.variants ? item.variants[0] : null,
        };
      }
    }
  }
  return {
    path,
    group: "Workbench",
    title: path === "/loading.html" ? "Runtime Synthesis" : path.replace(/^\//, ""),
    item: null,
    variant: null,
  };
}
