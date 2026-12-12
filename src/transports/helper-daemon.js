import { spawn } from "node:child_process";

/**
 * Manages a lazily-spawned persistent stdin/stdout line-protocol helper process
 * (e.g., macOS Swift hardware helpers with `--daemon`).
 *
 * - Serializes requests over one line-delimited pipe.
 * - Unrefs the child and idle timer so it never blocks Node exit.
 * - Auto-closes after `idleMs` of inactivity and restarts cleanly if needed.
 */
export function createLineHelperDaemon({
  args = ["--daemon"],
  idleMs = 30_000,
  timeoutMs = 3000,
} = {}) {
  let child = null;
  let activePath = null;
  let stdoutBuf = "";
  let idleTimer = null;
  let current = null;
  const queue = [];

  function clearIdleTimer() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function scheduleIdleShutdown() {
    clearIdleTimer();
    if (!child || current || queue.length > 0) return;
    idleTimer = setTimeout(() => {
      close();
    }, idleMs);
    idleTimer.unref?.();
  }

  function failAll(err) {
    if (current) {
      const item = current;
      current = null;
      clearTimeout(item.timer);
      item.reject(err);
    }
    while (queue.length) {
      const item = queue.shift();
      item.reject(err);
    }
  }

  function teardownChild(err = null) {
    clearIdleTimer();
    const proc = child;
    child = null;
    activePath = null;
    stdoutBuf = "";
    if (proc) {
      try { proc.stdin?.end(); } catch {}
      try { proc.kill(); } catch {}
    }
    if (err) failAll(err);
  }

  function pump() {
    if (current || !queue.length) {
      scheduleIdleShutdown();
      return;
    }
    if (!child || child.killed || !child.stdin?.writable) {
      failAll(new Error("Helper daemon not running"));
      return;
    }
    clearIdleTimer();
    const next = queue.shift();
    current = next;
    next.timer = setTimeout(() => {
      const err = new Error(`Helper daemon timed out after ${next.timeoutMs}ms`);
      err.code = "ETIMEDOUT";
      teardownChild(err);
    }, next.timeoutMs);
    next.timer.unref?.();

    try {
      child.stdin.write(`${next.line}\n`, "utf8");
    } catch (err) {
      teardownChild(err);
    }
  }

  function ensureStarted(binPath) {
    if (child && !child.killed && activePath === binPath && child.stdin?.writable) {
      return;
    }
    teardownChild(new Error("Helper daemon restarted"));
    const proc = spawn(binPath, args, {
      stdio: ["pipe", "pipe", "ignore"],
    });
    proc.unref?.();
    child = proc;
    activePath = binPath;
    stdoutBuf = "";

    proc.stdin?.on("error", () => {});
    proc.stdout?.setEncoding("utf8");
    proc.stdout?.on("data", (chunk) => {
      if (child !== proc) return;
      stdoutBuf += chunk;
      let nlIdx;
      while ((nlIdx = stdoutBuf.indexOf("\n")) !== -1) {
        const line = stdoutBuf.slice(0, nlIdx).replace(/\r$/, "");
        stdoutBuf = stdoutBuf.slice(nlIdx + 1);
        if (current) {
          const done = current;
          current = null;
          clearTimeout(done.timer);
          done.resolve(line);
          pump();
        }
      }
    });
    proc.on("error", (err) => {
      if (child === proc) teardownChild(err);
    });
    proc.on("exit", (code, signal) => {
      if (child === proc) {
        child = null;
        activePath = null;
        stdoutBuf = "";
        clearIdleTimer();
        failAll(new Error(`Helper daemon exited (${code ?? signal ?? "unknown"})`));
      }
    });
  }

  function send(binPath, line, callTimeoutMs = timeoutMs) {
    const cleanLine = String(line ?? "").replace(/[\r\n]+/g, " ");
    return new Promise((resolve, reject) => {
      try {
        ensureStarted(binPath);
      } catch (err) {
        reject(err);
        return;
      }
      queue.push({ line: cleanLine, timeoutMs: callTimeoutMs, resolve, reject, timer: null });
      pump();
    });
  }

  function close() {
    teardownChild(new Error("Helper daemon closed"));
  }

  return { send, close };
}
