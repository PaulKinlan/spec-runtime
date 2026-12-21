// Extracted Live App IDE starter mini-app templates & shared app CSS base.

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

export const SHARED_APP_CSS_BASE = `:root {
  color-scheme: light dark;
  --bg: #f7f5f0;
  --panel: #ffffff;
  --panel-alt: #f3efe7;
  --border: #ddd6ca;
  --border-strong: #c8bfb0;
  --text: #171614;
  --muted: #5d574d;
  --accent: #0f5cc0;
  --accent-hover: #0b4a9c;
  --accent-fg: #ffffff;
  --accent-soft: rgba(15, 92, 192, 0.10);
  --ok: #157a43;
  --ok-soft: rgba(21, 122, 67, 0.10);
  --warn: #a65207;
  --warn-soft: rgba(166, 82, 7, 0.11);
  --err: #c42b2b;
  --err-soft: rgba(196, 43, 43, 0.10);
  --code-bg: #141619;
  --code-fg: #e5eaf0;
  --code-border: #262b33;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    color-scheme: dark;
    --bg: #121315;
    --panel: #1c1f24;
    --panel-alt: #23272e;
    --border: #2c313a;
    --border-strong: #3d4452;
    --text: #eceef2;
    --muted: #9da5b4;
    --accent: #4d9cff;
    --accent-hover: #6cb0ff;
    --accent-fg: #0b1220;
    --accent-soft: rgba(77, 156, 255, 0.14);
    --ok: #3fd07d;
    --ok-soft: rgba(63, 208, 125, 0.13);
    --warn: #f0b13b;
    --warn-soft: rgba(240, 177, 59, 0.14);
    --err: #f86c6c;
    --err-soft: rgba(248, 108, 108, 0.14);
    --code-bg: #0e1013;
    --code-fg: #e5eaf0;
    --code-border: #252a32;
  }
}
:root[data-theme="light"] {
  color-scheme: light;
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #121315;
  --panel: #1c1f24;
  --panel-alt: #23272e;
  --border: #2c313a;
  --border-strong: #3d4452;
  --text: #eceef2;
  --muted: #9da5b4;
  --accent: #4d9cff;
  --accent-hover: #6cb0ff;
  --accent-fg: #0b1220;
  --accent-soft: rgba(77, 156, 255, 0.14);
  --ok: #3fd07d;
  --ok-soft: rgba(63, 208, 125, 0.13);
  --warn: #f0b13b;
  --warn-soft: rgba(240, 177, 59, 0.14);
  --err: #f86c6c;
  --err-soft: rgba(248, 108, 108, 0.14);
  --code-bg: #0e1013;
  --code-fg: #e5eaf0;
  --code-border: #252a32;
}
* { box-sizing: border-box; }
::selection { background: var(--accent-soft); color: var(--text); }
body {
  margin: 0;
  padding: 16px;
  background: var(--bg);
  color: var(--text);
  line-height: 1.48;
  font-size: 14px;
}
.app {
  max-width: 920px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.card {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 14px 16px;
}
.header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
h1 { margin: 0; font-size: 1.15rem; font-weight: 650; letter-spacing: -0.02em; }
h2 { margin: 0; font-size: 0.78rem; font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }
.subtitle { margin: 4px 0 0; font-size: 0.86rem; color: var(--muted); max-width: 65ch; }
.row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
input, select, textarea, button {
  font: inherit;
  font-size: 0.86rem;
  border-radius: 6px;
  border: 1px solid var(--border-strong);
  padding: 7px 11px;
  background: var(--panel);
  color: var(--text);
  min-height: 34px;
}
input::placeholder, textarea::placeholder { color: var(--muted); }
input:focus-visible, select:focus-visible, textarea:focus-visible, button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
button {
  cursor: pointer;
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-fg);
  font-weight: 600;
  transition: background-color 150ms ease, border-color 150ms ease;
}
button:hover:not(:disabled) {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}
button.secondary {
  background: var(--panel-alt);
  border-color: var(--border-strong);
  color: var(--text);
  font-weight: 500;
}
button.secondary:hover:not(:disabled) {
  background: var(--panel);
  border-color: var(--accent);
}
button:disabled { opacity: 0.52; cursor: not-allowed; }
.badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 0.74rem;
  font-weight: 500;
  border: 1px solid var(--border);
  background: var(--panel-alt);
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.badge.ok { color: var(--ok); background: var(--ok-soft); border-color: color-mix(in srgb, var(--ok) 35%, transparent); }
.badge.warn { color: var(--warn); background: var(--warn-soft); border-color: color-mix(in srgb, var(--warn) 35%, transparent); }
.badge.err { color: var(--err); background: var(--err-soft); border-color: color-mix(in srgb, var(--err) 35%, transparent); }
.mono { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace; }
.status-line { font-size: 0.82rem; color: var(--muted); margin: 0; }`;

export const IDE_DEMO_STARTERS = deepFreeze([
  {
    id: "dns-inspector",
    title: "DNS Record Inspector",
    description:
      "Queries A, AAAA, TXT, and MX DNS records via window.network.dns.lookup and inspects coarse OS network path telemetry via window.api.continuity.readNetworkPath.",
    apiStyle: "proxy",
    starter: true,
    tags: ["dns", "network", "host-transport", "continuity"],
    specHtml: "",
    html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>DNS Record Inspector</h1>
        <p class="subtitle">Auto-proxy host DNS lookup paired with coarse OS network path state.</p>
      </div>
      <div class="row">
        <span class="badge" id="net-status">Path: pending</span>
        <span class="badge" id="net-iface">Interface: --</span>
        <span class="badge" id="net-flags">DNS: --</span>
      </div>
    </div>
  </section>

  <section class="card">
    <form id="dns-form" class="row">
      <label for="hostname-input">Hostname</label>
      <input id="hostname-input" name="hostname" value="example.com" placeholder="example.com" required />
      <label for="record-type-select">Type</label>
      <select id="record-type-select" name="recordType">
        <option value="A" selected>A</option>
        <option value="AAAA">AAAA</option>
        <option value="TXT">TXT</option>
        <option value="MX">MX</option>
      </select>
      <button type="submit" id="lookup-btn">Resolve DNS</button>
      <button type="button" class="secondary" id="refresh-path-btn">Refresh Network Path</button>
    </form>
    <p class="status-line" id="dns-status">Ready to query example.com.</p>
  </section>

  <section class="card">
    <h2>Resolved Records</h2>
    <div class="table-wrap">
      <table id="dns-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Type</th>
            <th>Record Value</th>
            <th>Source</th>
          </tr>
        </thead>
        <tbody id="dns-tbody"></tbody>
      </table>
    </div>
  </section>
</main>`,
    css: `${SHARED_APP_CSS_BASE}
#dns-form { margin-bottom: 10px; }
#hostname-input { flex: 1 1 220px; }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
th, td {
  text-align: left;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
}
th { color: var(--muted); font-weight: 600; }
tbody tr:last-child td { border-bottom: none; }`,
    js: `const form = document.getElementById("dns-form");
const hostnameInput = document.getElementById("hostname-input");
const recordTypeSelect = document.getElementById("record-type-select");
const statusEl = document.getElementById("dns-status");
const tbody = document.getElementById("dns-tbody");
const netStatusBadge = document.getElementById("net-status");
const netIfaceBadge = document.getElementById("net-iface");
const netFlagsBadge = document.getElementById("net-flags");
const refreshPathBtn = document.getElementById("refresh-path-btn");

function makeCell(text, className = "") {
  const td = document.createElement("td");
  if (className) td.className = className;
  td.textContent = String(text);
  return td;
}

function renderRecords(records, recordType, sourceLabel) {
  const list = Array.isArray(records) ? records : [];
  if (list.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 4;
    td.textContent = "No records returned for this query.";
    tr.appendChild(td);
    tbody.replaceChildren(tr);
    return;
  }

  const rows = list.map((rec, idx) => {
    const tr = document.createElement("tr");
    let display = "";
    if (rec && typeof rec === "object") {
      if ("exchange" in rec) {
        display = \`\${rec.exchange} (priority \${rec.priority ?? 0})\`;
      } else {
        display = JSON.stringify(rec);
      }
    } else {
      display = String(rec);
    }
    tr.appendChild(makeCell(idx + 1, "mono"));
    tr.appendChild(makeCell(recordType, "mono"));
    tr.appendChild(makeCell(display, "mono"));
    tr.appendChild(makeCell(sourceLabel));
    return tr;
  });
  tbody.replaceChildren(...rows);
}

async function refreshNetworkPath() {
  netStatusBadge.textContent = "Path: reading...";
  try {
    const pathInfo = await window.api.continuity.readNetworkPath();
    const status = pathInfo?.status || "unknown";
    const iface = pathInfo?.interfaceClass || "other";
    const supportsDns = pathInfo?.supportsDns !== false;
    netStatusBadge.textContent = \`Path: \${status}\`;
    netStatusBadge.className = \`badge \${status === "satisfied" ? "ok" : "warn"}\`;
    netIfaceBadge.textContent = \`Interface: \${iface}\`;
    const flags = [
      supportsDns ? "DNS ok" : "No DNS",
      pathInfo?.isExpensive ? "expensive" : "unmetered",
      pathInfo?.isConstrained ? "constrained" : "normal",
    ];
    netFlagsBadge.textContent = flags.join(" / ");
  } catch (err) {
    netStatusBadge.textContent = "Path: unavailable";
    netStatusBadge.className = "badge err";
    netFlagsBadge.textContent = String(err?.message || err);
  }
}

async function runLookup(hostname, recordType) {
  const host = String(hostname || "example.com").trim();
  const type = String(recordType || "A").toUpperCase();
  statusEl.textContent = \`Resolving \${type} records for \${host}...\`;
  try {
    const result =
      host === "example.com" && type === "A"
        ? await window.network.dns.lookup("example.com")
        : await window.network.dns.lookup(host, { recordType: type });
    const records = Array.isArray(result) ? result : result?.records || [];
    const source = result?.source || "auto-proxy";
    renderRecords(records, result?.recordType || type, source);
    if (result?.error) {
      statusEl.textContent = \`Resolved with fallback warning for \${host}: \${result.error}\`;
    } else {
      statusEl.textContent = \`Found \${records.length} \${type} record(s) for \${host} via \${source}.\`;
    }
  } catch (err) {
    renderRecords([], type, "error");
    statusEl.textContent = \`Lookup failed: \${err?.message || String(err)}\`;
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  runLookup(hostnameInput.value, recordTypeSelect.value);
});

refreshPathBtn.addEventListener("click", () => {
  refreshNetworkPath();
});

refreshNetworkPath();
runLookup("example.com", "A");`,
  },

  {
    id: "haptic-bpm-pad",
    title: "Haptic BPM Rhythm Pad",
    description:
      "Interactive tactile rhythm pad calling window.api.haptics.pulse alongside tap-tempo BPM calculation, window.api.heartRate telemetry, and window.api.thermal readout.",
    apiStyle: "proxy",
    starter: true,
    tags: ["haptics", "bpm", "heart-rate", "thermal"],
    specHtml: "",
    html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>Haptic BPM Rhythm Pad</h1>
        <p class="subtitle">Tap pads for trackpad haptic pulses, rolling tap-tempo BPM, heart-rate readout, and thermal state.</p>
      </div>
      <div class="row">
        <span class="badge ok" id="bpm-badge">BPM: --</span>
        <span class="badge" id="hr-badge">HR: --</span>
        <span class="badge" id="thermal-badge">Thermal: --</span>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>Rhythm Pads</h2>
    <div class="pad-grid" id="pad-grid">
      <button type="button" class="pad" data-pattern="alignment" data-label="Alignment">Pad 1: Alignment</button>
      <button type="button" class="pad" data-pattern="generic" data-label="Generic">Pad 2: Generic</button>
      <button type="button" class="pad" data-pattern="levelChange" data-label="Level Change">Pad 3: Level Change</button>
      <button type="button" class="pad" data-pattern="alignment" data-label="Accent">Pad 4: Accent</button>
    </div>
    <div class="row" style="margin-top: 12px;">
      <button type="button" class="secondary" id="sync-hr-btn">Read Heart Rate</button>
      <button type="button" class="secondary" id="read-thermal-btn">Read Thermal</button>
      <button type="button" class="secondary" id="reset-bpm-btn">Reset Tempo</button>
    </div>
    <p class="status-line" id="pad-status" style="margin-top: 10px;">Tap any pad to pulse window.api.haptics.</p>
  </section>

  <section class="card">
    <h2>Beat History</h2>
    <div class="beat-strip" id="beat-strip"></div>
  </section>
</main>`,
    css: `${SHARED_APP_CSS_BASE}
.pad-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
}
.pad {
  min-height: 76px;
  background: linear-gradient(135deg, #1d4ed8, #0f766e);
  border: 1px solid rgba(56, 189, 248, 0.4);
  font-size: 0.92rem;
  transition: transform 90ms ease;
}
.pad:active { transform: scale(0.97); }
.beat-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-height: 36px;
  align-items: center;
}
.beat-chip {
  padding: 4px 8px;
  border-radius: 6px;
  background: var(--panel-alt);
  border: 1px solid var(--border);
  font-size: 0.78rem;
}`,
    js: `const padGrid = document.getElementById("pad-grid");
const bpmBadge = document.getElementById("bpm-badge");
const hrBadge = document.getElementById("hr-badge");
const thermalBadge = document.getElementById("thermal-badge");
const padStatus = document.getElementById("pad-status");
const beatStrip = document.getElementById("beat-strip");
const syncHrBtn = document.getElementById("sync-hr-btn");
const readThermalBtn = document.getElementById("read-thermal-btn");
const resetBpmBtn = document.getElementById("reset-bpm-btn");

const tapTimes = [];
const beatEvents = [];

function computeBpm() {
  if (tapTimes.length < 2) return null;
  const recent = tapTimes.slice(-8);
  let sum = 0;
  for (let i = 1; i < recent.length; i += 1) {
    sum += recent[i] - recent[i - 1];
  }
  const avgMs = sum / (recent.length - 1);
  if (avgMs <= 0) return null;
  return Math.round(60000 / avgMs);
}

function renderBeats() {
  if (beatEvents.length === 0) {
    const empty = document.createElement("span");
    empty.className = "status-line";
    empty.textContent = "No beats recorded yet.";
    beatStrip.replaceChildren(empty);
    return;
  }
  const chips = beatEvents.map((evt) => {
    const span = document.createElement("span");
    span.className = "beat-chip mono";
    span.textContent = \`\${evt.label} (\${evt.pattern})\`;
    return span;
  });
  beatStrip.replaceChildren(...chips);
}

async function triggerPad(pattern, label) {
  const now = Date.now();
  tapTimes.push(now);
  if (tapTimes.length > 16) tapTimes.shift();
  const bpm = computeBpm();
  bpmBadge.textContent = bpm ? \`BPM: \${bpm}\` : "BPM: tap again";

  beatEvents.push({ pattern, label, ts: now });
  if (beatEvents.length > 12) beatEvents.shift();
  renderBeats();

  try {
    const res =
      pattern === "alignment"
        ? await window.api.haptics.pulse("alignment")
        : await window.api.haptics.pulse(pattern);
    const mode = res?.simulated ? "simulated" : "hardware";
    padStatus.textContent = \`Triggered \${pattern} pulse (\${mode})\${bpm ? \` at \${bpm} BPM\` : ""}.\`;
  } catch (err) {
    padStatus.textContent = \`Haptic pulse error: \${err?.message || String(err)}\`;
  }
}

async function readHeartRate() {
  hrBadge.textContent = "HR: reading...";
  try {
    const reading = await window.api.heartRate.read();
    const val = reading?.bpm ?? reading?.devices?.[0]?.name ?? "ready";
    hrBadge.textContent = typeof val === "number" ? \`HR: \${val} bpm\` : \`HR: \${val}\`;
    hrBadge.className = "badge ok";
  } catch (err) {
    hrBadge.textContent = "HR: unavailable";
    hrBadge.className = "badge warn";
    padStatus.textContent = \`Heart-rate query failed: \${err?.message || String(err)}\`;
  }
}

async function readThermal() {
  thermalBadge.textContent = "Thermal: reading...";
  try {
    const snap = await window.api.thermal.readSnapshot();
    const state = snap?.thermalState || "nominal";
    const pct = snap?.batteryPercent != null ? \` (\${snap.batteryPercent}%)\` : "";
    thermalBadge.textContent = \`Thermal: \${state}\${pct}\`;
    thermalBadge.className = \`badge \${state === "nominal" ? "ok" : "warn"}\`;
  } catch (err) {
    thermalBadge.textContent = "Thermal: unavailable";
    thermalBadge.className = "badge err";
    padStatus.textContent = \`Thermal query failed: \${err?.message || String(err)}\`;
  }
}

padGrid.addEventListener("click", (event) => {
  const btn = event.target.closest("button[data-pattern]");
  if (!btn) return;
  triggerPad(btn.dataset.pattern, btn.dataset.label || btn.dataset.pattern);
});

syncHrBtn.addEventListener("click", () => readHeartRate());
readThermalBtn.addEventListener("click", () => readThermal());
resetBpmBtn.addEventListener("click", () => {
  tapTimes.length = 0;
  beatEvents.length = 0;
  bpmBadge.textContent = "BPM: --";
  padStatus.textContent = "Tap tempo cleared.";
  renderBeats();
});

renderBeats();
readThermal();`,
  },

  {
    id: "ambient-focus-timer",
    title: "Ambient Adaptive Focus Timer",
    description:
      "Adaptive Pomodoro focus timer reading window.api.ambientLight and window.api.presence, dimming the UI in low light and pausing cleanly on DND or lock.",
    apiStyle: "proxy",
    starter: true,
    tags: ["ambient-light", "presence", "focus", "timer"],
    specHtml: "",
    html: `<main class="app" id="focus-root" data-light-level="indoor">
  <section class="card">
    <div class="header">
      <div>
        <h1>Ambient Adaptive Focus Timer</h1>
        <p class="subtitle">Adjusts surface contrast to room illuminance and pauses cleanly on OS Do Not Disturb.</p>
      </div>
      <div class="row">
        <span class="badge" id="lux-badge">Light: --</span>
        <span class="badge" id="presence-badge">Presence: --</span>
      </div>
    </div>
  </section>

  <section class="card timer-card">
    <div class="row">
      <button type="button" class="secondary" id="mode-focus-btn">Focus (25:00)</button>
      <button type="button" class="secondary" id="mode-break-btn">Break (05:00)</button>
      <label class="row" style="margin-left: auto; font-size: 0.85rem;">
        <input type="checkbox" id="auto-pause-dnd" checked />
        Auto-pause & dim on DND
      </label>
    </div>
    <div class="clock mono" id="timer-clock">25:00</div>
    <progress id="timer-progress" max="1500" value="1500"></progress>
    <div class="row">
      <button type="button" id="start-btn">Start</button>
      <button type="button" class="secondary" id="pause-btn">Pause</button>
      <button type="button" class="secondary" id="reset-btn">Reset</button>
      <button type="button" class="secondary" id="poll-sensors-btn">Poll Ambient & Presence</button>
    </div>
    <p class="status-line" id="timer-status">Idle. Poll sensors or start a focus interval.</p>
  </section>

  <section class="card">
    <h2>Adaptation Log</h2>
    <ul class="log-list" id="focus-log"></ul>
  </section>
</main>`,
    css: `${SHARED_APP_CSS_BASE}
#focus-root[data-light-level="dark"] { --bg: #020617; --panel: #0f172a; --text: #cbd5e1; }
#focus-root[data-light-level="dim"] { --bg: #0b1120; --panel: #172033; --text: #e2e8f0; }
#focus-root[data-light-level="bright"] { --bg: #f1f5f9; --panel: #ffffff; --panel-alt: #f8fafc; --border: #cbd5e1; --text: #0f172a; --muted: #475569; }
#focus-root[data-light-level="sunlight"] { --bg: #ffffff; --panel: #f8fafc; --panel-alt: #ffffff; --border: #94a3b8; --text: #020617; --muted: #334155; }
#focus-root.is-dimmed .timer-card { opacity: 0.72; }
.timer-card { display: grid; gap: 12px; }
.clock { font-size: 3rem; font-weight: 700; letter-spacing: 0.04em; text-align: center; }
progress { width: 100%; height: 10px; }
.log-list { margin: 0; padding-left: 18px; display: grid; gap: 4px; font-size: 0.84rem; color: var(--muted); }`,
    js: `const root = document.getElementById("focus-root");
const luxBadge = document.getElementById("lux-badge");
const presenceBadge = document.getElementById("presence-badge");
const clockEl = document.getElementById("timer-clock");
const progressEl = document.getElementById("timer-progress");
const statusEl = document.getElementById("timer-status");
const logList = document.getElementById("focus-log");
const autoPauseDnd = document.getElementById("auto-pause-dnd");
const startBtn = document.getElementById("start-btn");
const pauseBtn = document.getElementById("pause-btn");
const resetBtn = document.getElementById("reset-btn");
const modeFocusBtn = document.getElementById("mode-focus-btn");
const modeBreakBtn = document.getElementById("mode-break-btn");
const pollBtn = document.getElementById("poll-sensors-btn");

let durationSec = 25 * 60;
let remainingSec = durationSec;
let timerId = null;
const entries = [];

function formatTime(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mins = String(Math.floor(s / 60)).padStart(2, "0");
  const secs = String(s % 60).padStart(2, "0");
  return \`\${mins}:\${secs}\`;
}

function addLog(message) {
  const stamp = new Date().toLocaleTimeString();
  entries.unshift(\`[\${stamp}] \${message}\`);
  if (entries.length > 10) entries.pop();
  const nodes = entries.map((line) => {
    const li = document.createElement("li");
    li.textContent = line;
    return li;
  });
  logList.replaceChildren(...nodes);
}

function renderClock() {
  clockEl.textContent = formatTime(remainingSec);
  progressEl.max = durationSec;
  progressEl.value = remainingSec;
}

function pauseTimer(reason = "Paused.") {
  if (timerId !== null) {
    clearInterval(timerId);
    timerId = null;
  }
  statusEl.textContent = reason;
}

function startTimer() {
  if (timerId !== null) return;
  if (remainingSec <= 0) remainingSec = durationSec;
  statusEl.textContent = "Timer running.";
  timerId = setInterval(() => {
    remainingSec -= 1;
    renderClock();
    if (remainingSec <= 0) {
      pauseTimer("Interval complete.");
      addLog("Focus interval reached 00:00.");
    }
  }, 1000);
}

function setMode(seconds, label) {
  pauseTimer(\`Switched to \${label} mode.\`);
  durationSec = seconds;
  remainingSec = seconds;
  renderClock();
  addLog(\`Mode set to \${label} (\${formatTime(seconds)}).\`);
}

async function pollSensors() {
  try {
    const light = await window.api.ambientLight.readQuantized();
    const level = String(light?.level || "indoor");
    const lux = light?.luxBucket ?? light?.illuminance ?? 180;
    root.dataset.lightLevel = level;
    luxBadge.textContent = \`Light: \${level} (\${lux} lux)\`;
    luxBadge.className = "badge ok";
    addLog(\`Ambient light bucket: \${level} (\${lux} lux).\`);
  } catch (err) {
    luxBadge.textContent = "Light: unavailable";
    luxBadge.className = "badge warn";
    addLog(\`Ambient light unavailable: \${err?.message || String(err)}\`);
  }

  try {
    const presence = await window.api.presence.readState();
    const state = String(presence?.state || "active");
    const dnd = state === "dnd" || Boolean(presence?.focusModeActive) || Boolean(presence?.screenLocked);
    presenceBadge.textContent = \`Presence: \${state}\${dnd ? " (DND)" : ""}\`;
    presenceBadge.className = \`badge \${dnd ? "warn" : "ok"}\`;
    root.classList.toggle("is-dimmed", dnd);
    if (dnd && autoPauseDnd.checked && timerId !== null) {
      pauseTimer("Paused cleanly: OS Focus/DND or lock active.");
      addLog("Auto-paused and dimmed timer due to OS DND/lock.");
    } else {
      addLog(\`Presence state: \${state} (idle bucket: \${presence?.idleBucket || "active"}).\`);
    }
  } catch (err) {
    presenceBadge.textContent = "Presence: unavailable";
    presenceBadge.className = "badge warn";
    addLog(\`Presence unavailable: \${err?.message || String(err)}\`);
  }
}

startBtn.addEventListener("click", () => startTimer());
pauseBtn.addEventListener("click", () => pauseTimer("Paused by user."));
resetBtn.addEventListener("click", () => {
  pauseTimer("Reset.");
  remainingSec = durationSec;
  renderClock();
});
modeFocusBtn.addEventListener("click", () => setMode(25 * 60, "Focus"));
modeBreakBtn.addEventListener("click", () => setMode(5 * 60, "Break"));
pollBtn.addEventListener("click", () => pollSensors());

renderClock();
pollSensors();`,
  },

  {
    id: "desktop-build-hud",
    title: "Desktop Build HUD",
    description:
      "Live build status HUD wiring window.api.desktopShell.setDockProgress, native toast notifications, global hotkey chip, and window.api.accelerator.readBudget.",
    apiStyle: "proxy",
    starter: true,
    tags: ["desktop-shell", "dock", "hotkey", "accelerator"],
    specHtml: "",
    html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>Desktop Build HUD</h1>
        <p class="subtitle">Synchronizes build progress to the OS dock, native notifications, hotkeys, and local accelerator budget.</p>
      </div>
      <div class="row">
        <span class="badge" id="accel-tier">Tier: --</span>
        <span class="badge" id="accel-backend">Backend: --</span>
        <span class="badge" id="accel-gb">Budget: --</span>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>Build Pipeline</h2>
    <div class="stage-row" id="stage-list"></div>
    <div class="row" style="margin-top: 12px;">
      <label for="progress-range">Dock Progress</label>
      <input type="range" id="progress-range" min="0" max="100" value="35" />
      <span class="mono" id="progress-label">35%</span>
    </div>
    <div class="row" style="margin-top: 10px;">
      <button type="button" id="advance-btn">Advance Stage</button>
      <button type="button" class="secondary" id="notify-btn">Send Build Toast</button>
      <button type="button" class="secondary" id="hotkey-btn">Register Hotkey (Alt+Shift+B)</button>
      <button type="button" class="secondary" id="clear-dock-btn">Clear Dock</button>
      <button type="button" class="secondary" id="budget-btn">Refresh Budget</button>
    </div>
    <p class="status-line" id="hud-status" style="margin-top: 10px;">Ready to sync build HUD with desktop shell.</p>
  </section>

  <section class="card">
    <h2>HUD Event Stream</h2>
    <ul class="log-list" id="hud-log"></ul>
  </section>
</main>`,
    css: `${SHARED_APP_CSS_BASE}
.stage-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px;
}
.stage-chip {
  padding: 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--panel-alt);
  font-size: 0.85rem;
}
.stage-chip.active { border-color: var(--accent); color: var(--accent); }
.stage-chip.done { border-color: var(--ok); color: var(--ok); }
#progress-range { flex: 1 1 200px; }
.log-list { margin: 0; padding-left: 18px; display: grid; gap: 4px; font-size: 0.84rem; color: var(--muted); }`,
    js: `const STAGES = [
  { id: "lint", label: "1. Lint", pct: 25 },
  { id: "bundle", label: "2. Bundle", pct: 50 },
  { id: "test", label: "3. Test", pct: 75 },
  { id: "release", label: "4. Release", pct: 100 },
];

const stageList = document.getElementById("stage-list");
const progressRange = document.getElementById("progress-range");
const progressLabel = document.getElementById("progress-label");
const advanceBtn = document.getElementById("advance-btn");
const notifyBtn = document.getElementById("notify-btn");
const hotkeyBtn = document.getElementById("hotkey-btn");
const clearDockBtn = document.getElementById("clear-dock-btn");
const budgetBtn = document.getElementById("budget-btn");
const hudStatus = document.getElementById("hud-status");
const hudLog = document.getElementById("hud-log");
const accelTier = document.getElementById("accel-tier");
const accelBackend = document.getElementById("accel-backend");
const accelGb = document.getElementById("accel-gb");

let stageIdx = 1;
let hotkeyRegistered = false;
const events = [];

function pushLog(msg) {
  events.unshift(\`[\${new Date().toLocaleTimeString()}] \${msg}\`);
  if (events.length > 10) events.pop();
  hudLog.replaceChildren(
    ...events.map((line) => {
      const li = document.createElement("li");
      li.textContent = line;
      return li;
    }),
  );
}

function renderStages(pct) {
  const nodes = STAGES.map((stage, i) => {
    const div = document.createElement("div");
    const done = pct >= stage.pct;
    const active = !done && i === stageIdx;
    div.className = \`stage-chip\${done ? " done" : active ? " active" : ""}\`;
    div.textContent = \`\${stage.label} — \${done ? "done" : active ? "running" : "queued"}\`;
    return div;
  });
  stageList.replaceChildren(...nodes);
}

async function syncDockProgress(pct, badge) {
  const ratio = pct === null ? null : Math.max(0, Math.min(1, pct / 100));
  progressLabel.textContent = pct === null ? "cleared" : \`\${pct}%\`;
  renderStages(pct ?? 0);
  try {
    await window.api.desktopShell.setDockProgress(ratio, badge);
    hudStatus.textContent =
      ratio === null ? "Cleared dock progress." : \`Dock progress synced to \${pct}% (badge: \${badge || "none"}).\`;
    pushLog(hudStatus.textContent);
  } catch (err) {
    hudStatus.textContent = \`Dock update failed: \${err?.message || String(err)}\`;
    pushLog(hudStatus.textContent);
  }
}

async function sendBuildToast(title, body, urgency = "normal") {
  try {
    await window.api.desktopShell.postNativeNotification({ title, body, urgency, silent: false });
    hudStatus.textContent = \`Posted native notification: \${title}\`;
    pushLog(hudStatus.textContent);
  } catch (err) {
    hudStatus.textContent = \`Notification failed: \${err?.message || String(err)}\`;
    pushLog(hudStatus.textContent);
  }
}

async function toggleHotkey() {
  try {
    if (!hotkeyRegistered) {
      await window.api.desktopShell.registerGlobalHotkey("Alt+Shift+B", "build-hud-trigger");
      hotkeyRegistered = true;
      hotkeyBtn.textContent = "Unregister Hotkey (Alt+Shift+B)";
      hudStatus.textContent = "Registered global hotkey Alt+Shift+B.";
    } else {
      await window.api.desktopShell.unregisterGlobalHotkey({ id: "build-hud-trigger" });
      hotkeyRegistered = false;
      hotkeyBtn.textContent = "Register Hotkey (Alt+Shift+B)";
      hudStatus.textContent = "Unregistered global hotkey Alt+Shift+B.";
    }
    pushLog(hudStatus.textContent);
  } catch (err) {
    hudStatus.textContent = \`Hotkey toggle failed: \${err?.message || String(err)}\`;
    pushLog(hudStatus.textContent);
  }
}

async function refreshBudget() {
  try {
    const budget = await window.api.accelerator.readBudget();
    accelTier.textContent = \`Tier: \${budget?.tier || "medium"}\`;
    accelTier.className = "badge ok";
    accelBackend.textContent = \`Backend: \${budget?.backend || "cpu-only"}\`;
    accelGb.textContent = \`Model cap: \${budget?.recommendedModelGb ?? 4} GB\${budget?.unifiedMemory ? " unified" : ""}\`;
    pushLog(\`Accelerator budget: \${budget?.tier} / \${budget?.backend}\`);
  } catch (err) {
    accelTier.textContent = "Tier: unavailable";
    accelTier.className = "badge warn";
    pushLog(\`Accelerator query failed: \${err?.message || String(err)}\`);
  }
}

progressRange.addEventListener("change", () => {
  const pct = Number(progressRange.value);
  stageIdx = Math.min(STAGES.length - 1, Math.floor(pct / 25));
  syncDockProgress(pct, pct === 100 ? "OK" : String(stageIdx + 1));
});

advanceBtn.addEventListener("click", async () => {
  stageIdx = (stageIdx + 1) % STAGES.length;
  const stage = STAGES[stageIdx];
  progressRange.value = String(stage.pct);
  await syncDockProgress(stage.pct, stage.pct === 100 ? "OK" : String(stageIdx + 1));
  if (stage.pct === 100) {
    await sendBuildToast("Build Complete", "All 4 pipeline stages passed.", "normal");
  }
});

notifyBtn.addEventListener("click", () => {
  sendBuildToast("Build HUD Status", \`Current pipeline progress: \${progressRange.value}%\`, "normal");
});

hotkeyBtn.addEventListener("click", () => toggleHotkey());
clearDockBtn.addEventListener("click", () => {
  progressRange.value = "0";
  stageIdx = 0;
  syncDockProgress(null, null);
});
budgetBtn.addEventListener("click", () => refreshBudget());

renderStages(Number(progressRange.value));
refreshBudget();`,
  },

  {
    id: "local-ai-scratchpad",
    title: "Local AI Text Scratchpad",
    description:
      "On-device text analyzer and jailed workspace note saver calling window.api.localVision.analyzeText and window.api.fileWorkspace.writeSampleFile.",
    apiStyle: "proxy",
    starter: true,
    tags: ["local-ai", "vision", "file-workspace", "scratchpad"],
    specHtml: "",
    html: `<main class="app">
  <section class="card">
    <div class="header">
      <div>
        <h1>Local AI Text Scratchpad</h1>
        <p class="subtitle">Analyzes text on-device via window.api.localVision and persists notes inside a jailed window.api.fileWorkspace.</p>
      </div>
      <span class="badge mono" id="byte-counter">0 / 8192 B</span>
    </div>
  </section>

  <section class="card">
    <div class="row" style="margin-bottom: 10px;">
      <label for="file-name-input">Workspace File</label>
      <input id="file-name-input" value="scratchpad-note.md" />
      <button type="button" id="analyze-btn">Analyze Text</button>
      <button type="button" class="secondary" id="translate-btn">Translate Preview (ES)</button>
      <button type="button" class="secondary" id="save-file-btn">Save to Workspace</button>
    </div>
    <textarea id="scratchpad-input" rows="6">Spec runtime exposes host capabilities behind explicit consent and strict schema boundaries. Local text analysis and jailed file storage run without sending drafts off-device.</textarea>
    <p class="status-line" id="scratchpad-status" style="margin-top: 8px;">Ready for local analysis.</p>
  </section>

  <section class="card">
    <h2>Analysis Output</h2>
    <div class="metrics-grid" id="metrics-grid"></div>
    <p class="status-line mono" id="translation-output" style="margin-top: 10px;"></p>
  </section>

  <section class="card">
    <h2>Jailed Workspace Files</h2>
    <ul class="file-list" id="workspace-files"></ul>
  </section>
</main>`,
    css: `${SHARED_APP_CSS_BASE}
textarea { width: 100%; resize: vertical; }
.metrics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px;
}
.metric-box {
  background: var(--panel-alt);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px;
}
.metric-label { font-size: 0.75rem; color: var(--muted); text-transform: uppercase; }
.metric-value { font-size: 1rem; font-weight: 600; margin-top: 4px; }
.file-list { margin: 0; padding-left: 18px; display: grid; gap: 4px; font-size: 0.85rem; }`,
    js: `const encoder = new TextEncoder();
const inputEl = document.getElementById("scratchpad-input");
const filenameEl = document.getElementById("file-name-input");
const byteCounterEl = document.getElementById("byte-counter");
const statusEl = document.getElementById("scratchpad-status");
const metricsGrid = document.getElementById("metrics-grid");
const translationOutput = document.getElementById("translation-output");
const workspaceFilesEl = document.getElementById("workspace-files");
const analyzeBtn = document.getElementById("analyze-btn");
const translateBtn = document.getElementById("translate-btn");
const saveFileBtn = document.getElementById("save-file-btn");

function updateByteCounter() {
  const bytes = encoder.encode(inputEl.value).length;
  byteCounterEl.textContent = \`\${bytes} / 8192 B\`;
  byteCounterEl.className = \`badge mono \${bytes > 8192 ? "err" : "ok"}\`;
  return bytes;
}

function renderMetrics(pairs) {
  const cards = pairs.map(([label, value]) => {
    const box = document.createElement("div");
    box.className = "metric-box";
    const lbl = document.createElement("div");
    lbl.className = "metric-label";
    lbl.textContent = label;
    const val = document.createElement("div");
    val.className = "metric-value mono";
    val.textContent = String(value);
    box.appendChild(lbl);
    box.appendChild(val);
    return box;
  });
  metricsGrid.replaceChildren(...cards);
}

async function refreshWorkspaceFiles() {
  try {
    const listing = await window.api.fileWorkspace.listWorkspace();
    const files = Array.isArray(listing?.files) ? listing.files : [];
    if (files.length === 0) {
      const li = document.createElement("li");
      li.textContent = "Workspace is empty. Save a note to create a jailed file.";
      workspaceFilesEl.replaceChildren(li);
      return;
    }
    const items = files.map((file) => {
      const li = document.createElement("li");
      li.className = "mono";
      const tagSuffix = Array.isArray(file.tags) && file.tags.length ? \` [\${file.tags.join(", ")}]\` : "";
      li.textContent = \`\${file.path} (\${file.sizeBytes ?? 0} B)\${tagSuffix}\`;
      return li;
    });
    workspaceFilesEl.replaceChildren(...items);
  } catch (err) {
    const li = document.createElement("li");
    li.textContent = \`Workspace listing unavailable: \${err?.message || String(err)}\`;
    workspaceFilesEl.replaceChildren(li);
  }
}

async function runAnalyze() {
  const bytes = updateByteCounter();
  if (bytes > 8192) {
    statusEl.textContent = "Input exceeds 8192-byte localVision cap.";
    return;
  }
  statusEl.textContent = "Running local text analysis...";
  try {
    const res = await window.api.localVision.analyzeText(inputEl.value);
    const words = res?.wordCount ?? inputEl.value.trim().split(/\\s+/).filter(Boolean).length;
    const sentences = res?.sentenceCount ?? inputEl.value.split(/[.!?]+/).filter((s) => s.trim()).length;
    const lang = res?.language || res?.detectedLanguage || "en";
    const sentiment = res?.sentiment || res?.tone || "neutral";
    renderMetrics([
      ["Language", lang],
      ["Words", words],
      ["Sentences", sentences],
      ["Tone", sentiment],
      ["Bytes", res?.byteLength ?? bytes],
    ]);
    statusEl.textContent = "Local text analysis complete.";
  } catch (err) {
    statusEl.textContent = \`Analysis failed: \${err?.message || String(err)}\`;
  }
}

async function runTranslate() {
  const bytes = updateByteCounter();
  if (bytes > 8192) {
    statusEl.textContent = "Input exceeds 8192-byte cap for translation preview.";
    return;
  }
  statusEl.textContent = "Generating offline translation preview...";
  try {
    const res = await window.api.localVision.translatePreview({
      text: inputEl.value,
      sourceLocale: "en",
      targetLocale: "es",
    });
    translationOutput.textContent = \`ES Preview: \${res?.translatedText || res?.text || JSON.stringify(res)}\`;
    statusEl.textContent = "Offline translation preview ready.";
  } catch (err) {
    statusEl.textContent = \`Translation preview failed: \${err?.message || String(err)}\`;
  }
}

async function saveToWorkspace() {
  const name = filenameEl.value.trim() || "scratchpad-note.md";
  statusEl.textContent = \`Saving \${name} to jailed workspace...\`;
  try {
    const written = await window.api.fileWorkspace.writeSampleFile(name, inputEl.value);
    statusEl.textContent = \`Saved \${written?.path || name} (\${written?.sizeBytes ?? updateByteCounter()} B).\`;
    await refreshWorkspaceFiles();
  } catch (err) {
    statusEl.textContent = \`Workspace save failed: \${err?.message || String(err)}\`;
  }
}

inputEl.addEventListener("input", () => updateByteCounter());
analyzeBtn.addEventListener("click", () => runAnalyze());
translateBtn.addEventListener("click", () => runTranslate());
saveFileBtn.addEventListener("click", () => saveToWorkspace());

updateByteCounter();
runAnalyze();
refreshWorkspaceFiles();`,
  },
]);
