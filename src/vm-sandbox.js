/**
 * Shared utilities for isolated `node:vm` contract-testing sandboxes across
 * verifier, interop lab, ergonomics bake-off, security fuzzer, DevRel DX check,
 * surface synthesizer, and host synthesizer.
 */

export class MockCustomEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.detail = init?.detail ?? null;
  }
}

export function createTrackedTimers() {
  const activeTimeouts = new Set();
  const activeIntervals = new Set();

  const trackedSetTimeout = (fn, ms, ...args) => {
    const id = setTimeout(() => {
      activeTimeouts.delete(id);
      fn(...args);
    }, ms);
    activeTimeouts.add(id);
    return id;
  };

  const trackedClearTimeout = (id) => {
    activeTimeouts.delete(id);
    clearTimeout(id);
  };

  const trackedSetInterval = (fn, ms, ...args) => {
    const id = setInterval(fn, ms, ...args);
    activeIntervals.add(id);
    return id;
  };

  const trackedClearInterval = (id) => {
    activeIntervals.delete(id);
    clearInterval(id);
  };

  function cleanup() {
    for (const id of activeTimeouts) clearTimeout(id);
    activeTimeouts.clear();
    for (const id of activeIntervals) clearInterval(id);
    activeIntervals.clear();
  }

  return {
    setTimeout: trackedSetTimeout,
    clearTimeout: trackedClearTimeout,
    setInterval: trackedSetInterval,
    clearInterval: trackedClearInterval,
    activeTimeouts,
    activeIntervals,
    cleanup,
  };
}

export function createBaseBrowserGlobals(timers) {
  return {
    EventTarget,
    Event,
    CustomEvent: MockCustomEvent,
    AbortController,
    AbortSignal,
    DataView,
    Uint8Array,
    ArrayBuffer,
    TextEncoder,
    TextDecoder,
    DOMException,
    Error,
    TypeError,
    RangeError,
    SyntaxError,
    Math,
    Date,
    JSON,
    Promise,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    queueMicrotask,
    console,
    performance: { now: () => Date.now() },
  };
}

export function resolveGlobalMount(sandbox, mountPath) {
  const parts = String(mountPath || "")
    .split(".")
    .filter(Boolean);
  if (parts.length === 0) return undefined;
  let cur;
  if (parts[0] === "window" || parts[0] === "self" || parts[0] === "globalThis") {
    parts.shift();
    cur = sandbox.window ?? sandbox;
  } else if (parts[0] === "navigator") {
    parts.shift();
    cur = sandbox.navigator;
  } else {
    cur = sandbox.window ?? sandbox;
  }
  for (const key of parts) {
    if (!cur || (typeof cur !== "object" && typeof cur !== "function")) return undefined;
    cur = cur[key];
  }
  return cur;
}
