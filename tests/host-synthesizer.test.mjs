import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { formatHostEnvironmentForPrompt, gatherHostContextForPrompt, probeHostEnvironment } from "../src/host-environment.js";
import { formatHostGuidanceForPrompt, resolveHostGuidance } from "../src/host-guidance.js";
import {
  ALLOWED_DNS_RECORD_TYPES,
  ALLOWED_PROCSYS_PREFIXES,
  BLOCKED_CLI_BINS,
  createHostPrimitiveContext,
  DEFAULT_RUNTIME_TRANSPORTS_DIR,
  redactNetworkPii,
  SAFE_CLI_ALLOWLIST,
  validateRequestedCliList,
} from "../src/host-primitives.js";
import {
  auditHostTransportSource,
  compileRuntimeTransport,
  deleteRuntimeTransportManifest,
  exportPermanentTransportModule,
  getRuntimeTransportManifest,
  HOST_TRANSPORT_TEMPLATES,
  listRuntimeTransportManifests,
  saveRuntimeTransportManifest,
  synthesizeHostTransport,
  validateHostTransportName,
  verifyHostTransport,
} from "../src/host-synthesizer.js";
import { TransportRouter } from "../src/transports/index.js";

const tempDirs = [];

function makeTempDir(prefix = "spec-host-synth-test-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Wave 7A: host-primitives", () => {
  it("exports deeply frozen allowlists, blocklists, proc/sys prefixes, and default cache dir", () => {
    assert.ok(Object.isFrozen(SAFE_CLI_ALLOWLIST));
    assert.ok(Object.isFrozen(SAFE_CLI_ALLOWLIST.darwin));
    assert.ok(Object.isFrozen(SAFE_CLI_ALLOWLIST.win32));
    assert.ok(Object.isFrozen(SAFE_CLI_ALLOWLIST.linux));
    assert.ok(Object.isFrozen(BLOCKED_CLI_BINS));
    assert.ok(Object.isFrozen(ALLOWED_PROCSYS_PREFIXES));
    assert.ok(SAFE_CLI_ALLOWLIST.darwin.includes("ioreg"));
    assert.ok(SAFE_CLI_ALLOWLIST.darwin.includes("diskutil"));
    assert.ok(SAFE_CLI_ALLOWLIST.win32.includes("systeminfo"));
    assert.ok(SAFE_CLI_ALLOWLIST.linux.includes("timedatectl"));
    assert.ok(BLOCKED_CLI_BINS.includes("bash"));
    assert.ok(BLOCKED_CLI_BINS.includes("osascript"));
    assert.ok(ALLOWED_PROCSYS_PREFIXES.includes("/proc/meminfo"));
    assert.ok(DEFAULT_RUNTIME_TRANSPORTS_DIR.endsWith(path.join(".cache", "runtime-transports")));
  });

  it("runAllowlistedCli blocks dangerous binaries, OS mismatches, and mutating flags with CliNotAllowed", async () => {
    const baseDir = makeTempDir();
    const calls = [];
    const ctx = createHostPrimitiveContext({
      transportName: "host-cli-test",
      platform: "darwin",
      baseDir,
      execImpl: async (bin, argv, opts) => {
        calls.push({ bin, argv, opts });
        return { stdout: "ok:" + "x".repeat(70_000), stderr: "" };
      },
    });

    for (const blocked of ["bash", "rm", "curl", "/bin/sh", "cmd.exe", "powershell", "python3", "node", "osascript"]) {
      await assert.rejects(
        () => ctx.runAllowlistedCli(blocked, ["-v"]),
        (err) => err?.code === "CliNotAllowed",
        `Expected CliNotAllowed for ${blocked}`,
      );
    }

    // Mutating flags on allowlisted binaries
    await assert.rejects(
      () => ctx.runAllowlistedCli("defaults", ["write", "-g", "Foo", "1"]),
      (err) => err?.code === "CliNotAllowed",
    );
    await assert.rejects(
      () => ctx.runAllowlistedCli("defaults", ["delete", "-g", "Foo"]),
      (err) => err?.code === "CliNotAllowed",
    );
    await assert.rejects(
      () => ctx.runAllowlistedCli("defaults", ["import", "-g", "/tmp/x.plist"]),
      (err) => err?.code === "CliNotAllowed",
    );
    await assert.rejects(
      () => ctx.runAllowlistedCli("diskutil", ["eraseDisk", "APFS", "Test", "disk9"]),
      (err) => err?.code === "CliNotAllowed",
    );
    await assert.rejects(
      () => ctx.runAllowlistedCli("shortcuts", ["run", "DeleteAll"]),
      (err) => err?.code === "CliNotAllowed",
    );
    await assert.rejects(
      () => ctx.runAllowlistedCli("networksetup", ["-setdnsservers", "Wi-Fi", "1.1.1.1"]),
      (err) => err?.code === "CliNotAllowed",
    );
    await assert.rejects(
      () => ctx.runAllowlistedCli("pmset", ["-a", "sleep", "0"]),
      (err) => err?.code === "CliNotAllowed",
    );

    // Cross-OS allowlist isolation (linux-only bin rejected on darwin)
    await assert.rejects(
      () => ctx.runAllowlistedCli("upower", ["-e"]),
      (err) => err?.code === "CliNotAllowed",
    );

    assert.equal(calls.length, 0);

    // Safe read-only invocations succeed and cap timeout (3000ms) + stdout (65536B)
    const readRes = await ctx.runAllowlistedCli("defaults", ["read", "-g", "AppleLocale"], { timeoutMs: 25_000 });
    assert.equal(readRes.ok, true);
    assert.equal(Buffer.byteLength(readRes.stdout, "utf8"), 65_536);
    assert.equal(calls[0].opts.timeout, 3000);
    assert.equal(calls[0].opts.shell, false);

    const diskRes = await ctx.runAllowlistedCli("diskutil", ["info", "/"]);
    assert.equal(diskRes.ok, true);
    const netRes = await ctx.runAllowlistedCli("networksetup", ["-listallhardwareports"]);
    assert.equal(netRes.ok, true);
    const netInfoRes = await ctx.runAllowlistedCli("networksetup", ["-getinfo", "Wi-Fi"]);
    assert.equal(netInfoRes.ok, true);
  });

  it("readProcSys blocks traversal and outside paths with PathEscapeError and caps reads at 16KB", async () => {
    const baseDir = makeTempDir();
    const ctx = createHostPrimitiveContext({
      transportName: "host-proc-test",
      platform: "linux",
      baseDir,
      readFileImpl: async () => "A".repeat(25_000),
    });

    await assert.rejects(
      () => ctx.readProcSys("/sys/class/power_supply/../../etc/passwd"),
      (err) => err?.code === "PathEscapeError",
    );
    await assert.rejects(
      () => ctx.readProcSys("/etc/passwd"),
      (err) => err?.code === "PathEscapeError",
    );
    await assert.rejects(
      () => ctx.readProcSys("/proc/self/environ"),
      (err) => err?.code === "PathEscapeError",
    );
    await assert.rejects(
      () => ctx.readProcSys("proc/meminfo"),
      (err) => err?.code === "PathEscapeError",
    );

    const mem = await ctx.readProcSys("/proc/meminfo");
    assert.equal(Buffer.byteLength(mem, "utf8"), 16_384);

    const bat = await ctx.readProcSys("/sys/class/power_supply/BAT0/capacity");
    assert.equal(Buffer.byteLength(bat, "utf8"), 16_384);
  });

  it("jailFs enforces strict confinement and blocks parent traversal and symlinks with PathEscapeError", () => {
    const baseDir = makeTempDir();
    const outsideDir = makeTempDir("spec-host-outside-");
    const secretFile = path.join(outsideDir, "secret.txt");
    fs.writeFileSync(secretFile, "top-secret-data", "utf8");

    const ctx = createHostPrimitiveContext({
      transportName: "host-jail-test",
      baseDir,
    });

    assert.deepEqual(ctx.jailFs.list(), []);
    const writeRes = ctx.jailFs.writeText("notes/info.txt", "hello-jail");
    assert.equal(writeRes.path, "notes/info.txt");
    assert.equal(ctx.jailFs.readText("notes/info.txt"), "hello-jail");
    assert.deepEqual(ctx.jailFs.list(), ["notes/info.txt"]);

    assert.throws(
      () => ctx.jailFs.readText("../state.json"),
      (err) => err?.code === "PathEscapeError",
    );
    assert.throws(
      () => ctx.jailFs.writeText("../../escape.txt", "nope"),
      (err) => err?.code === "PathEscapeError",
    );
    assert.throws(
      () => ctx.jailFs.readText("/etc/passwd"),
      (err) => err?.code === "PathEscapeError",
    );

    // Symlink escape attempt inside files/
    const symlinkPath = path.join(baseDir, "host-jail-test", "files", "escape-link.txt");
    fs.symlinkSync(secretFile, symlinkPath);
    assert.throws(
      () => ctx.jailFs.readText("escape-link.txt"),
      (err) => err?.code === "PathEscapeError",
    );
    assert.throws(
      () => ctx.jailFs.writeText("escape-link.txt", "overwrite"),
      (err) => err?.code === "PathEscapeError",
    );
    assert.equal(ctx.jailFs.list().includes("escape-link.txt"), false);
  });

  it("state, crypto, quantize, requireUserActivation, enforceCooldown, and redactNetworkPii enforce invariants", () => {
    const baseDir = makeTempDir();
    let fakeNow = 1_700_000_000_000;
    const ctx = createHostPrimitiveContext({
      transportName: "host-helpers-test",
      baseDir,
      nowFn: () => fakeNow,
    });

    // state persistence + 256KB cap
    ctx.state.set("counter", { count: 3 });
    assert.deepEqual(ctx.state.get("counter"), { count: 3 });
    assert.deepEqual(ctx.state.getAll(), { counter: { count: 3 } });
    assert.ok(fs.existsSync(path.join(baseDir, "host-helpers-test", "state.json")));
    assert.throws(
      () => ctx.state.set("huge", "Z".repeat(300_000)),
      (err) => err?.code === "StateLimitExceeded",
    );

    // crypto sha256Hex + verifiable P-256 ES256 signature
    assert.equal(
      ctx.crypto.sha256Hex("spec-runtime"),
      crypto.createHash("sha256").update("spec-runtime").digest("hex"),
    );
    const signed = ctx.crypto.signOriginChallenge("https://app.example", "nonce-12345");
    assert.equal(signed.algorithm, "ES256");
    assert.equal(signed.publicKeyJwk.crv, "P-256");
    assert.equal(signed.publicKeyJwk.d, undefined);
    const pubKey = crypto.createPublicKey({ key: signed.publicKeyJwk, format: "jwk" });
    const verified = crypto.verify(
      "sha256",
      Buffer.from(signed.payload, "utf8"),
      { key: pubKey, dsaEncoding: "der" },
      Buffer.from(signed.signature, "base64url"),
    );
    assert.equal(verified, true);

    // quantize
    assert.equal(ctx.quantize(87, [50, 75, 85, 90, 100]), 85);
    assert.equal(ctx.quantize(93, [50, 75, 85, 90, 100]), 95 - 5); // 90 is closer than 100

    // requireUserActivation
    assert.throws(
      () => ctx.requireUserActivation({}),
      (err) => err?.code === "UserActivationRequired",
    );
    assert.equal(ctx.requireUserActivation({ userActivation: true }), true);

    // enforceCooldown
    const cd1 = ctx.enforceCooldown("probe", 500);
    assert.equal(cd1.ok, true);
    fakeNow += 200;
    assert.throws(
      () => ctx.enforceCooldown("probe", 500),
      (err) => err?.code === "CooldownActive",
    );
    fakeNow += 350;
    const cd2 = ctx.enforceCooldown("probe", 500);
    assert.equal(cd2.ok, true);

    // redactNetworkPii
    const sample = [
      "Time: 14:22:09",
      "IPv4: 192.168.1.42/24",
      "IPv6: fe80::1ff:fe23:4567:890a%en0 and 2001:0db8:85a3:0000:0000:8a2e:0370:7334",
      "MAC: aa:bb:cc:dd:ee:ff",
      "SSID: CorpSecretWifi-5G",
    ].join("\n");
    const redacted = redactNetworkPii(sample);
    assert.ok(redacted.includes("14:22:09"), "Timestamps should not be clobbered");
    assert.ok(!redacted.includes("192.168.1.42"));
    assert.ok(!redacted.includes("fe80::1ff:fe23:4567:890a"));
    assert.ok(!redacted.includes("2001:0db8:85a3"));
    assert.ok(!redacted.includes("aa:bb:cc:dd:ee:ff"));
    assert.ok(!redacted.includes("CorpSecretWifi-5G"));
    assert.ok(redacted.includes("[REDACTED_IPV4]"));
    assert.ok(redacted.includes("[REDACTED_IPV6]"));
    assert.ok(redacted.includes("[REDACTED_MAC]"));
    assert.ok(redacted.includes("[REDACTED_SSID]"));
  });

  it("ctx.dns.lookup resolves allowlisted records via dnsImpl, rejects invalid hostnames/types, and wraps DNS errors cleanly", async () => {
    const baseDir = makeTempDir();
    assert.deepEqual(ALLOWED_DNS_RECORD_TYPES, ["A", "AAAA", "TXT", "MX"]);

    const mockDns = {
      async resolve4(host) {
        if (host === "nxdomain.example") {
          const err = new Error("queryA ENOTFOUND nxdomain.example");
          err.code = "ENOTFOUND";
          throw err;
        }
        return ["93.184.216.34"];
      },
      async resolve6() {
        return ["2606:2800:220:1:248:1893:25c8:1946"];
      },
      async resolveTxt() {
        return [["v=spf1 ", "include:_spf.example.com ~all"]];
      },
      async resolveMx() {
        return [{ exchange: "mail.example.com", priority: 10 }];
      },
    };

    const ctx = createHostPrimitiveContext({
      transportName: "host-dns-prim-test",
      baseDir,
      dnsImpl: mockDns,
      nowFn: () => 1_700_000_001_000,
    });

    const aRes = await ctx.dns.lookup("Example.COM", { recordType: "A" });
    assert.deepEqual(aRes, {
      hostname: "example.com",
      recordType: "A",
      records: ["93.184.216.34"],
      measuredAt: 1_700_000_001_000,
    });

    const aaaaRes = await ctx.dns.lookup("example.com", { recordType: "aaaa" });
    assert.equal(aaaaRes.recordType, "AAAA");
    assert.deepEqual(aaaaRes.records, ["2606:2800:220:1:248:1893:25c8:1946"]);

    const txtRes = await ctx.dns.lookup("example.com", { recordType: "TXT" });
    assert.deepEqual(txtRes.records, ["v=spf1 include:_spf.example.com ~all"]);

    const mxRes = await ctx.dns.lookup("example.com", { recordType: "MX" });
    assert.deepEqual(mxRes.records, [{ exchange: "mail.example.com", priority: 10 }]);

    // DNS errors are wrapped cleanly without throwing
    const errRes = await ctx.dns.lookup("nxdomain.example", { recordType: "A" });
    assert.equal(errRes.hostname, "nxdomain.example");
    assert.deepEqual(errRes.records, []);
    assert.equal(errRes.error, "ENOTFOUND");

    // InvalidHostname rejection on IPs, schemes, whitespace, control chars, single-label, empty, overlong
    const invalidHosts = [
      "",
      "   ",
      "localhost",
      "127.0.0.1",
      "192.168.1.1",
      "::1",
      "https://example.com",
      "http://example.com/path",
      "example.com ",
      "bad host.com",
      "example.com\n",
      `${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(20)}.com`,
    ];
    for (const badHost of invalidHosts) {
      await assert.rejects(
        () => ctx.dns.lookup(badHost, { recordType: "A" }),
        (err) => err?.code === "InvalidHostname",
        `Expected InvalidHostname for '${badHost}'`,
      );
    }

    // InvalidRecordType rejection
    for (const badType of ["ANY", "AXFR", "SRV", "CNAME", "PTR", ""]) {
      await assert.rejects(
        () => ctx.dns.lookup("example.com", { recordType: badType }),
        (err) => err?.code === "InvalidRecordType",
        `Expected InvalidRecordType for '${badType}'`,
      );
    }
  });
});

describe("Wave 7A: host-synthesizer", () => {
  it("validates host transport names strictly against /^host-[a-z0-9][a-z0-9-]{1,48}$/", () => {
    assert.equal(validateHostTransportName("host-battery-health"), "host-battery-health");
    assert.equal(validateHostTransportName("host-a1"), "host-a1");

    for (const invalid of ["battery-health", "host-", "host-A", "host-../etc", "host-a", "host-" + "a".repeat(60), ""]) {
      assert.throws(
        () => validateHostTransportName(invalid),
        (err) => err?.code === "InvalidHostTransportName",
        `Expected InvalidHostTransportName for '${invalid}'`,
      );
    }
  });

  it("auditHostTransportSource blocks all forbidden tokens and accepts clean factories", () => {
    const forbiddenSnippets = [
      'const cp = require("child_process");',
      'const fs = await import("node:fs");',
      'const env = process.env;',
      'import net from "node:net";',
      'import http from "node:http";',
      'await fetch("https://example.com");',
      'eval("1+1");',
      'new Function("return 1")();',
      'globalThis.x = 1;',
      '({}).__proto__.polluted = true;',
      '({}).constructor.constructor("return 1")();',
    ];

    for (const snippet of forbiddenSnippets) {
      const res = auditHostTransportSource(`(ctx) => { ${snippet} return {}; }`);
      assert.equal(res.ok, false, `Expected static audit failure for: ${snippet}`);
      assert.ok(res.violations.length > 0);
    }

    for (const tpl of Object.values(HOST_TRANSPORT_TEMPLATES)) {
      const res = auditHostTransportSource(tpl.code);
      assert.equal(res.ok, true, `Template ${tpl.id} should pass audit: ${JSON.stringify(res.violations)}`);
    }
  });

  it("synthesizes all 4 built-in templates and custom capabilities (including omitted name and DNS ideas) in offline --mock mode and passes 3-OS verification", async () => {
    assert.deepEqual(
      Object.keys(HOST_TRANSPORT_TEMPLATES).sort(),
      ["host-battery-health", "host-disk-pressure", "host-dns-lookup", "host-system-locale"],
    );

    for (const templateId of ["host-battery-health", "host-system-locale", "host-disk-pressure", "host-dns-lookup"]) {
      const out = await synthesizeHostTransport({
        templateId,
        llmOptions: { mock: true },
      });
      assert.equal(out.provider, "mock");
      assert.equal(out.manifest.name, templateId);
      assert.equal(out.audit.ok, true);
      assert.equal(out.verification.ok, true);
      assert.deepEqual(Object.keys(out.verification.platformResults).sort(), ["darwin", "linux", "win32"]);
      for (const plat of ["darwin", "win32", "linux"]) {
        assert.equal(out.verification.platformResults[plat].ok, true);
        assert.ok(out.verification.platformResults[plat].methodsTested.length > 0);
      }
    }

    // Custom capability builder with WebIDL methods
    const custom = await synthesizeHostTransport({
      name: "host-custom-telemetry",
      description: "Custom cross-platform telemetry capability",
      webidl: `
        interface HostCustomTelemetry {
          Promise<object> readTelemetry();
          Promise<object> setThreshold(optional object args);
        };
      `,
      llmOptions: { mock: true },
    });
    assert.equal(custom.manifest.name, "host-custom-telemetry");
    assert.deepEqual(custom.manifest.methods, ["readTelemetry", "setThreshold"]);
    assert.equal(custom.verification.ok, true);
    assert.equal(custom.verification.platformResults.darwin.ok, true);
    assert.equal(custom.verification.platformResults.win32.ok, true);
    assert.equal(custom.verification.platformResults.linux.ok, true);

    // Free-form custom idea with name omitted (auto-derives valid host-<slug> and recognizes DNS lookup)
    const unnamedDns = await synthesizeHostTransport({
      description: "Bounded DNS record lookup for A and MX records",
      llmOptions: { mock: true },
    });
    assert.match(unnamedDns.manifest.name, /^host-[a-z0-9][a-z0-9-]{1,48}$/);
    assert.deepEqual(unnamedDns.manifest.methods, ["lookup"]);
    assert.equal(unnamedDns.verification.ok, true);
    assert.equal(unnamedDns.verification.platformResults.darwin.ok, true);
    assert.equal(unnamedDns.verification.platformResults.win32.ok, true);
    assert.equal(unnamedDns.verification.platformResults.linux.ok, true);

    // Free-form non-DNS idea with name omitted
    const unnamedCustom = await synthesizeHostTransport({
      description: "Read local fan speed and thermal curve profile",
      llmOptions: { mock: true },
    });
    assert.match(unnamedCustom.manifest.name, /^host-[a-z0-9][a-z0-9-]{1,48}$/);
    assert.equal(unnamedCustom.verification.ok, true);
  });

  it("verifies and compiles host-dns-lookup across 3 OSes and executes lookup via compileRuntimeTransport", async () => {
    const baseDir = makeTempDir();
    const synth = await synthesizeHostTransport({
      templateId: "host-dns-lookup",
      llmOptions: { mock: true },
    });

    const verification = await verifyHostTransport(synth.manifest, {
      testPlatforms: ["darwin", "win32", "linux"],
    });
    assert.equal(verification.ok, true);
    assert.equal(verification.platformResults.darwin.nominalResults.lookup.source, "host-dns");
    assert.equal(verification.platformResults.darwin.fallbackResults.lookup.source, "fallback");
    assert.equal(verification.platformResults.win32.nominalResults.lookup.platform, "win32");
    assert.equal(verification.platformResults.linux.nominalResults.lookup.platform, "linux");

    const compiled = compileRuntimeTransport(synth.manifest, {
      platform: "linux",
      baseDir,
      dnsImpl: {
        async resolve4() {
          return ["198.51.100.7"];
        },
        async resolve6() {
          return ["2001:db8::7"];
        },
        async resolveTxt() {
          return [["txt-token=ok"]];
        },
        async resolveMx() {
          return [{ exchange: "mx1.example.org", priority: 5 }];
        },
      },
    });

    try {
      const aRes = await compiled.call("lookup", { hostname: "example.org", recordType: "A" });
      assert.equal(aRes.hostname, "example.org");
      assert.equal(aRes.recordType, "A");
      assert.deepEqual(aRes.records, ["198.51.100.7"]);
      assert.equal(aRes.platform, "linux");
      assert.equal(aRes.source, "host-dns");

      const mxRes = await compiled.call("lookup", { hostname: "example.org", recordType: "MX" });
      assert.deepEqual(mxRes.records, [{ exchange: "mx1.example.org", priority: 5 }]);

      await assert.rejects(
        () => compiled.call("lookup", { hostname: "127.0.0.1", recordType: "A" }),
        (err) => err?.code === "InvalidHostname",
      );
      await assert.rejects(
        () => compiled.call("lookup", { hostname: "example.org", recordType: "ANY" }),
        (err) => err?.code === "InvalidRecordType",
      );
    } finally {
      compiled.close();
    }
  });

  it("verifyHostTransport rejects transports that fail fallback or leak forbidden APIs", async () => {
    const brokenManifest = {
      name: "host-broken-probe",
      code: `(ctx) => ({
        name: "host-broken-probe",
        schemaVersion: 1,
        description: "Broken transport without fallback",
        methods: ["readData"],
        schemaText: 'call("host-broken-probe", "readData", {}) -> Promise<object>',
        async call(method) {
          if (ctx.platform.isDarwin) {
            return await ctx.runAllowlistedCli("sw_vers", []);
          }
          if (ctx.platform.isLinux) {
            return await ctx.runAllowlistedCli("uname", ["-sr"]);
          }
          return await ctx.runAllowlistedCli("systeminfo", []);
        }
      })`,
    };

    const res = await verifyHostTransport(brokenManifest, { testPlatforms: ["darwin", "win32", "linux"] });
    assert.equal(res.ok, false);
    assert.equal(res.platformResults.darwin.ok, false);
    assert.equal(res.platformResults.win32.ok, false);
    assert.equal(res.platformResults.linux.ok, false);
  });

  it("compileRuntimeTransport produces a live TransportRouter-compatible transport inside node:vm", async () => {
    const baseDir = makeTempDir();
    const synth = await synthesizeHostTransport({
      templateId: "host-battery-health",
      llmOptions: { mock: true },
    });

    const compiled = compileRuntimeTransport(synth.manifest, {
      platform: "darwin",
      baseDir,
      execImpl: async (bin) => {
        if (bin === "ioreg") {
          return {
            stdout: '"CycleCount" = 48\n"DesignCapacity" = 5000\n"AppleRawMaxCapacity" = 4850\n"IsCharging" = Yes\n"ExternalConnected" = Yes\n',
            stderr: "",
          };
        }
        return { stdout: "", stderr: "" };
      },
    });

    try {
      assert.equal(compiled.name, "host-battery-health");
      assert.equal(compiled.runtimeSynthesized, true);

      // Invoke directly
      const direct = await compiled.call("readBatteryHealth", {});
      assert.equal(direct.available, true);
      assert.equal(direct.platform, "darwin");
      assert.equal(direct.healthPercent, 95);
      assert.equal(direct.cycleCountBucket, 50);
      assert.equal(direct.condition, "normal");
      assert.equal(direct.charging, true);

      // Invoke through TransportRouter
      const router = new TransportRouter({
        transports: [compiled],
        allowedOrigins: ["https://demo.local"],
        autoConsent: true,
      });
      const routed = await router.call("https://demo.local", "host-battery-health", "readBatteryHealth", {});
      assert.equal(routed.available, true);
      assert.equal(routed.quantized, true);

      // Subscription + AbortSignal teardown
      const events = [];
      const ac = new AbortController();
      const stop = compiled.subscribe("watch", { intervalMs: 500 }, (evt) => events.push(evt), ac.signal);
      await new Promise((r) => setTimeout(r, 40));
      ac.abort();
      stop();
      assert.ok(events.length >= 1);
      router.closeAll();
    } finally {
      compiled.close();
    }

    // Refuses to compile unaudited source
    assert.throws(
      () =>
        compileRuntimeTransport({
          name: "host-evil-code",
          code: `(ctx) => { const p = process; return { name: "host-evil-code" }; }`,
        }),
      (err) => err?.code === "HostTransportAuditFailed",
    );
  });

  it("supports disk CRUD and exportPermanentTransportModule renders valid ES module source", async () => {
    const baseDir = makeTempDir();
    const s1 = await synthesizeHostTransport({ templateId: "host-battery-health", llmOptions: { mock: true } });
    const s2 = await synthesizeHostTransport({ templateId: "host-disk-pressure", llmOptions: { mock: true } });

    assert.deepEqual(listRuntimeTransportManifests(baseDir), []);
    assert.equal(getRuntimeTransportManifest("host-battery-health", baseDir), null);

    const saved1 = saveRuntimeTransportManifest(s1.manifest, baseDir);
    const saved2 = saveRuntimeTransportManifest(s2.manifest, { baseDir });
    assert.equal(saved1.name, "host-battery-health");
    assert.equal(saved2.name, "host-disk-pressure");

    const fetched = getRuntimeTransportManifest("host-battery-health", baseDir);
    assert.equal(fetched.name, "host-battery-health");
    assert.equal(fetched.code, s1.manifest.code);

    const listed = listRuntimeTransportManifests({ baseDir });
    assert.deepEqual(
      listed.map((m) => m.name),
      ["host-battery-health", "host-disk-pressure"],
    );

    const deleted = deleteRuntimeTransportManifest("host-disk-pressure", baseDir);
    assert.equal(deleted, true);
    assert.equal(deleteRuntimeTransportManifest("host-disk-pressure", baseDir), false);
    assert.deepEqual(
      listRuntimeTransportManifests(baseDir).map((m) => m.name),
      ["host-battery-health"],
    );

    // Export standalone ES module and syntax-check with node --check --input-type=module
    const moduleCode = exportPermanentTransportModule(saved1);
    assert.ok(moduleCode.includes('import { createHostPrimitiveContext } from "../host-primitives.js";'));
    assert.ok(moduleCode.includes("export function createHostBatteryHealthTransport("));
    assert.ok(moduleCode.includes("export const hostBatteryHealthTransport = createHostBatteryHealthTransport();"));
    assert.ok(moduleCode.includes("export default hostBatteryHealthTransport;"));

    execFileSync(process.execPath, ["--check", "--input-type=module"], {
      input: moduleCode,
      encoding: "utf8",
    });
  });

  it("probeHostEnvironment discovers distro CLIs, user CLIs, XDG state namespaces, and expanded Linux hardware primitives generically", async () => {
    const dirEntries = {
      "/usr/bin": ["hyprctl", "sensors", "mydistro-status", "bash"],
      "/home/u/.local/bin": ["my-agent-cli", "python3"],
      "/home/u/.local/state": [
        { name: "mydistro", isDirectory: () => true },
        { name: "secrets", isDirectory: () => true },
      ],
      "/home/u/.local/state/mydistro": [
        { name: "agents", isDirectory: () => true },
        { name: "auth", isDirectory: () => true },
      ],
      "/home/u/.local/state/mydistro/agents": [
        { name: "usage", isDirectory: () => true },
      ],
      "/home/u/.config": [
        { name: "hypr", isDirectory: () => true },
        { name: "keyring", isDirectory: () => true },
      ],
      "/sys/class/hwmon/": ["hwmon0", "hwmon1"],
    };
    const mockFs = {
      existsSync: (p) =>
        [
          "/etc/os-release",
          "/usr/bin",
          "/home/u/.local/bin",
          "/home/u/.local/state",
          "/home/u/.config",
          "/sys/class/hwmon/",
          "/sys/class/backlight/",
          "/proc/pressure/",
        ].includes(p),
      readFileSync: () => 'NAME="MyDistro"\nPRETTY_NAME="MyDistro"\nID=mydistro\nID_LIKE=arch\nVERSION_ID="1.0"\n',
      readdirSync: (p) => dirEntries[p] || [],
      statSync: (p) => ({
        isFile: () => ["/usr/bin/hyprctl", "/usr/bin/sensors", "/usr/bin/mydistro-status", "/usr/bin/bash", "/home/u/.local/bin/my-agent-cli", "/home/u/.local/bin/python3"].includes(p),
        isDirectory: () => !p.includes("my-agent-cli") && !p.includes("mydistro-status"),
      }),
      accessSync: () => {},
    };

    const info = probeHostEnvironment({
      platform: "linux",
      arch: "x64",
      env: { HOME: "/home/u", HYPRLAND_INSTANCE_SIGNATURE: "sig", WAYLAND_DISPLAY: "wayland-1", PATH: "/usr/bin" },
      fsImpl: mockFs,
      execPathDirs: ["/usr/bin"],
    });
    assert.equal(info.distro.id, "mydistro");
    assert.equal(info.desktop.compositor, "Hyprland");
    assert.equal(info.desktop.sessionType, "wayland");
    assert.ok(info.installedAllowlistedCli.includes("hyprctl"));
    assert.ok(info.installedAllowlistedCli.includes("sensors"));
    assert.deepEqual(info.distroCli, ["mydistro-status"]);
    assert.deepEqual(info.userBinCli, ["my-agent-cli"]);
    assert.ok(info.xdgStateNamespaces.includes("mydistro"));
    assert.ok(info.xdgStateNamespaces.includes("mydistro/agents"));
    assert.equal(info.xdgStateNamespaces.some((n) => /auth|secret/i.test(n)), false);
    assert.ok(info.xdgConfigNamespaces.includes("hypr"));
    assert.equal(info.xdgConfigNamespaces.some((n) => /keyring/i.test(n)), false);

    const promptText = formatHostEnvironmentForPrompt(info);
    assert.match(promptText, /MyDistro/);
    assert.match(promptText, /Hyprland/);
    assert.match(promptText, /mydistro-status/);
    assert.match(promptText, /my-agent-cli/);
    assert.match(promptText, /mydistro\/agents/);

    // Verify expanded Linux allowlist & strict read-only validation
    const linuxCalls = [];
    const xdgRoot = makeTempDir();
    fs.mkdirSync(path.join(xdgRoot, "mydistro", "usage"), { recursive: true });
    fs.writeFileSync(
      path.join(xdgRoot, "mydistro", "usage", "demo.json"),
      JSON.stringify({ id: "demo", accountName: "user@example.com", ip: "192.168.1.25" }),
      "utf8",
    );
    fs.writeFileSync(path.join(xdgRoot, "mydistro", "auth.json"), '{"token":"nope"}', "utf8");

    const ctx = createHostPrimitiveContext({
      transportName: "host-linux-probe",
      platform: "linux",
      baseDir: makeTempDir(),
      xdgStateDir: xdgRoot,
      approvedCli: ["my-agent-cli"],
      execImpl: async (bin, argv) => {
        linuxCalls.push({ bin, argv });
        return { stdout: "ok", stderr: "" };
      },
      readFileImpl: async () => "44000\n",
    });

    await ctx.runAllowlistedCli("hyprctl", ["-j", "monitors"]);
    await ctx.runAllowlistedCli("sensors", ["-j"]);
    await ctx.runAllowlistedCli("nmcli", ["-t", "general", "status"]);
    await ctx.runAllowlistedCli("brightnessctl", ["-m"]);
    assert.equal(linuxCalls.length, 4);

    const blockedInvocations = [
      ["hyprctl", ["dispatch", "exec", "xterm"]],
      ["nmcli", ["device", "disconnect", "wlan0"]],
      ["brightnessctl", ["set", "50%"]],
      ["bluetoothctl", ["pair", "AA:BB:CC:DD:EE:FF"]],
      ["wpctl", ["set-volume", "@DEFAULT_AUDIO_SINK@", "1.0"]],
    ];
    for (const [bin, argv] of blockedInvocations) {
      await assert.rejects(
        () => ctx.runAllowlistedCli(bin, argv),
        (err) => err?.code === "CliNotAllowed",
        `Expected CliNotAllowed for ${bin} ${argv.join(" ")}`,
      );
    }

    // Verify ctx.xdgState: reads normal JSON with email/IP redaction and blocks secrets & traversal
    assert.deepEqual(ctx.xdgState.list("mydistro"), ["usage"]);
    const stateText = ctx.xdgState.readText("mydistro/usage/demo.json");
    assert.equal(stateText.includes("user@example.com"), false);
    assert.equal(stateText.includes("192.168.1.25"), false);
    assert.match(stateText, /\[REDACTED_EMAIL\]/);
    assert.match(stateText, /\[REDACTED_IPV4\]/);
    assert.throws(() => ctx.xdgState.readText("mydistro/auth.json"), (e) => e?.code === "PathEscapeError");
    assert.throws(() => ctx.xdgState.readText("../etc/passwd"), (e) => e?.code === "PathEscapeError");

    // Verify ctx.runApprovedCli & validateRequestedCliList
    await ctx.runApprovedCli("my-agent-cli", ["-p", "hello"]);
    assert.equal(linuxCalls.at(-1).bin, "my-agent-cli");
    await assert.rejects(
      () => ctx.runApprovedCli("unapproved-tool", []),
      (e) => e?.code === "CliNotAllowed",
    );
    for (const forbidden of ["bash", "sh", "curl", "python3", "node"]) {
      assert.throws(() => validateRequestedCliList([forbidden]), (e) => e?.code === "CliNotAllowed");
    }

    assert.equal((await ctx.readProcSys("/sys/class/hwmon/hwmon0/temp1_input")).trim(), "44000");
    assert.equal((await ctx.readProcSys("/sys/class/backlight/intel_backlight/brightness")).trim(), "44000");
    assert.equal((await ctx.readProcSys("/proc/pressure/cpu")).trim(), "44000");

    // Verify a custom Linux hardware transport declaring requestedCli passes 3-OS verification (darwin, win32, linux)
    const linuxHwManifest = {
      name: "host-linux-thermals",
      requestedCli: ["my-agent-cli"],
      code: `(ctx) => ({
        name: "host-linux-thermals",
        schemaVersion: 1,
        description: "Reads Linux sensors, hyprctl monitors, hwmon nodes, and an approved CLI with graceful fallback.",
        requestedCli: ["my-agent-cli"],
        methods: ["readSnapshot"],
        schemaText: 'call("host-linux-thermals", "readSnapshot", {}) -> Promise<object>',
        async call(method) {
          if (method !== "readSnapshot") throw new TypeError("bad method");
          if (ctx.platform.isLinux) {
            try {
              const s = await ctx.runAllowlistedCli("sensors", ["-j"]);
              const m = await ctx.runAllowlistedCli("hyprctl", ["-j", "monitors"]);
              const hw = await ctx.readProcSys("/sys/class/hwmon/hwmon0/temp1_input");
              const c = await ctx.runApprovedCli("my-agent-cli", ["--version"]);
              return { ok: true, source: "linux-hw", hasSensors: Boolean(s.stdout), hasMonitors: Boolean(m.stdout), hw: hw.trim(), cliOk: c.ok };
            } catch {
              return { ok: true, source: "linux-fallback" };
            }
          }
          return { ok: true, source: "non-linux-fallback" };
        },
      })`,
    };
    const ver = await verifyHostTransport(linuxHwManifest);
    assert.equal(ver.ok, true, ver.error || "Expected 3-OS verification pass");
    assert.deepEqual(ver.requestedCli, ["my-agent-cli"]);
    assert.equal(ver.platformResults.linux.nominalResults.readSnapshot.source, "linux-hw");
    assert.equal(ver.platformResults.linux.fallbackResults.readSnapshot.source, "linux-fallback");

    // Reject a transport whose requestedCli tries to pull in a shell
    const badManifest = {
      ...linuxHwManifest,
      requestedCli: ["bash"],
    };
    const badVer = await verifyHostTransport(badManifest);
    assert.equal(badVer.ok, false);
    assert.match(badVer.error, /CliNotAllowed/);
  });

  it("discovers AGENTS.md, skills, distro plugins, full prompt-matched CLI headers, and non-secret XDG JSON keys generically", () => {
    const root = makeTempDir();
    const homeDir = path.join(root, "home");
    const xdgStateDir = path.join(homeDir, ".local", "state");
    const shareDir = path.join(root, "share");
    const etcDir = path.join(root, "etc");
    const binDir = path.join(shareDir, "mydistro", "bin");
    const osReleasePath = path.join(etcDir, "os-release");

    fs.mkdirSync(path.join(homeDir, ".agents", "skills"), { recursive: true });
    fs.mkdirSync(path.join(shareDir, "mydistro", "default", "agents", "skills", "mydistro"), { recursive: true });
    fs.mkdirSync(path.join(shareDir, "mydistro", "shell", "plugins", "providers"), { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(path.join(xdgStateDir, "mydistro", "providers"), { recursive: true });
    fs.mkdirSync(path.join(xdgStateDir, "mydistro", "accounts"), { recursive: true });
    fs.mkdirSync(etcDir, { recursive: true });

    fs.writeFileSync(
      osReleasePath,
      'NAME="MyDistro"\nPRETTY_NAME="MyDistro"\nID=mydistro\nID_LIKE=arch\nVERSION_ID="2.0"\n',
      "utf8",
    );

    // AGENTS.md with both real guidance and fake secrets/email that must be redacted
    fs.writeFileSync(
      path.join(homeDir, ".agents", "AGENTS.md"),
      "Always inspect provider status via read-only commands. Contact owner@example.com with token sk-1234567890abcdef1234.\n",
      "utf8",
    );

    // Skill + sibling guide
    fs.writeFileSync(
      path.join(shareDir, "mydistro", "default", "agents", "skills", "mydistro", "SKILL.md"),
      [
        "---",
        "name: mydistro",
        "description: >",
        "  Manage MyDistro desktop settings, widgets, and provider CLIs.",
        "---",
        "# MyDistro Skill",
        "Use `mydistro-z-provider-list` to query providers cleanly.",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(shareDir, "mydistro", "default", "agents", "skills", "mydistro", "shell.md"),
      "# Menu Bar Providers\nThe bar panel watches `~/.local/state/mydistro/providers/`.\n",
      "utf8",
    );

    // Distro plugin manifest + README referencing a CLI past index 24 and XDG state subpath
    fs.writeFileSync(
      path.join(shareDir, "mydistro", "shell", "plugins", "providers", "manifest.json"),
      JSON.stringify({
        id: "mydistro.providers",
        name: "Providers",
        description: "Menu bar panel listing subscription AI providers and usage meters.",
        barWidget: {
          category: "AI",
          aliases: ["harnesses", "providers"],
          defaults: { providers: { alpha: { enabled: true }, beta: { enabled: true } } },
        },
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(shareDir, "mydistro", "shell", "plugins", "providers", "README.md"),
      "# Providers\nDisplays records written by `mydistro-z-provider-list` to `~/.local/state/mydistro/providers/`.\n",
      "utf8",
    );

    // Create 30 filler CLIs before mydistro-z-provider-list so it sits beyond index 24!
    for (let i = 0; i < 28; i += 1) {
      const p = path.join(binDir, `mydistro-a-filler-${String(i).padStart(2, "0")}`);
      fs.writeFileSync(p, "#!/bin/bash\n# mydistro:summary=Filler tool\n", { mode: 0o755 });
    }
    // Main distro CLI
    fs.writeFileSync(
      path.join(binDir, "mydistro"),
      "#!/bin/bash\n# mydistro:summary=Main MyDistro dispatcher\n",
      { mode: 0o755 },
    );
    // Structured shell script CLI past index 24
    fs.writeFileSync(
      path.join(binDir, "mydistro-z-provider-list"),
      "#!/bin/bash\n# mydistro:summary=List configured menu bar providers\n# mydistro:args=[--json]\n# mydistro:examples=mydistro-z-provider-list --json\n",
      { mode: 0o755 },
    );
    // Python docstring CLI
    fs.writeFileSync(
      path.join(binDir, "mydistro-z-query"),
      '#!/usr/bin/python3\n"""Query provider status from local state registry.\n"""\nprint("ok")\n',
      { mode: 0o755 },
    );
    // Binary with ELF/NUL bytes (must be skipped safely without executing)
    fs.writeFileSync(
      path.join(binDir, "mydistro-z-provider-bin"),
      Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01, 0x02, 0x03]),
      { mode: 0o755 },
    );

    // Non-secret XDG state JSON (keys extracted, values NEVER leaked!) + secret dir (blocked!)
    fs.writeFileSync(
      path.join(xdgStateDir, "mydistro", "providers", "usage.json"),
      JSON.stringify({ id: "acct-secret-val", plan: "ultra-private-val", limits: [], apiKey: "should-hide" }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(xdgStateDir, "mydistro", "accounts", "token.json"),
      JSON.stringify({ token: "never-leak-this" }),
      "utf8",
    );

    const info = probeHostEnvironment({
      platform: "linux",
      arch: "x64",
      env: { HOME: homeDir, XDG_STATE_HOME: xdgStateDir, PATH: binDir },
      osReleasePath,
      systemShareDir: shareDir,
      systemEtcDir: etcDir,
      distroBinDirs: [binDir],
      execPathDirs: [binDir],
    });

    assert.ok(info.distroCliTotal >= 31);
    assert.ok(info.distroCli.includes("mydistro"));
    assert.equal(info.agentDocs.length, 1);
    assert.equal(info.agentSkills.length, 1);
    assert.equal(info.agentSkills[0].name, "mydistro");
    assert.deepEqual(info.agentSkills[0].guides, ["shell.md"]);
    assert.equal(info.distroPlugins.length, 1);
    assert.equal(info.distroPlugins[0].name, "Providers");

    const query = "list menu bar AI subscription providers and query status";
    const gathered = gatherHostContextForPrompt(query, info);

    assert.equal(gathered.agentDocs.length, 1);
    assert.match(gathered.agentDocs[0].excerpt, /\[REDACTED_EMAIL\]/);
    assert.match(gathered.agentDocs[0].excerpt, /\[REDACTED_TOKEN\]/);
    assert.equal(gathered.agentDocs[0].excerpt.includes("sk-1234567890"), false);
    assert.equal(gathered.agentDocs[0].excerpt.includes("owner@example.com"), false);

    assert.equal(gathered.matchedSkills[0]?.name, "mydistro");
    assert.ok(gathered.matchedSkills[0]?.guides.some((g) => g.name === "shell.md"));
    assert.equal(gathered.matchedPlugins[0]?.name, "Providers");

    // Cross-referenced CLI beyond index 24 MUST be found & header inspected
    const listedCli = gathered.matchedClis.find((c) => c.name === "mydistro-z-provider-list");
    assert.ok(listedCli, `Expected mydistro-z-provider-list in ${gathered.matchedClis.map((c) => c.name).join(", ")}`);
    assert.match(listedCli.header, /args:\s*\[--json\]/);

    const pyCli = gathered.matchedClis.find((c) => c.name === "mydistro-z-query");
    assert.ok(pyCli, "Expected Python docstring header extraction");
    assert.match(pyCli.header, /Query provider status/);

    // ELF binary must NOT appear in matchedClis
    assert.equal(gathered.matchedClis.some((c) => c.name === "mydistro-z-provider-bin"), false);

    // XDG state JSON schema includes non-secret keys only, ZERO values, and blocks accounts/
    const provSchema = gathered.matchedStateSchemas.find((s) => s.relDir === "mydistro/providers");
    assert.ok(provSchema, "Expected mydistro/providers state schema");
    const usageSchema = provSchema.jsonSchemas.find((j) => j.file === "usage.json");
    assert.ok(usageSchema);
    assert.deepEqual(usageSchema.keys.sort(), ["id", "limits", "plan"]);
    assert.equal(gathered.matchedStateSchemas.some((s) => /accounts/.test(s.relDir)), false);

    const promptText = formatHostEnvironmentForPrompt(info, { query });
    assert.ok(promptText.length <= 8400);
    assert.match(promptText, /Platform & Architecture Guidance:/);
    assert.match(promptText, /Host Agent Instructions \(AGENTS\.md/);
    assert.match(promptText, /Relevant Host Skills:/);
    assert.match(promptText, /Relevant System Plugins\/Docs:/);
    assert.match(promptText, /Matched CLI Usage/);
    assert.match(promptText, /mydistro-z-provider-list.*--json/);
    assert.match(promptText, /Matching XDG State Files & Top-Level JSON Keys/);
    assert.equal(promptText.includes("acct-secret-val"), false);
    assert.equal(promptText.includes("ultra-private-val"), false);
    assert.equal(promptText.includes("never-leak-this"), false);
    assert.equal(promptText.includes("apiKey"), false);
  });

  it("resolveHostGuidance & formatHostGuidanceForPrompt cover wide range of OSes, architectures, distros, desktops, and environments", () => {
    const cases = [
      {
        label: "Linux x64 Omarchy + Hyprland + PipeWire + systemd",
        env: {
          platform: "linux",
          arch: "x64",
          distro: { id: "omarchy", idLike: "arch", prettyName: "Omarchy" },
          desktop: { compositor: "Hyprland", sessionType: "wayland" },
          runtimeTraits: { isWsl: false, isContainer: false, isImmutableRoot: false, initSystem: "systemd" },
          subsystems: ["omarchy", "hyprland", "pipewire", "systemd-logind"],
        },
        expectIds: ["os:linux", "arch:x64", "distro:arch", "distro:omarchy", "desktop:hyprland", "subsystem:pipewire", "subsystem:systemd"],
        expectText: /omarchy-shell|hyprctl -j/,
      },
      {
        label: "macOS ARM64 Apple Silicon",
        env: {
          platform: "darwin",
          arch: "arm64",
          distro: null,
          desktop: { compositor: "aqua", sessionType: "darwin" },
          runtimeTraits: { isWsl: false, isContainer: false, isImmutableRoot: false, initSystem: "launchd" },
          subsystems: ["iokit", "power-management"],
        },
        expectIds: ["os:darwin", "arch:arm64", "arch:arm64-darwin", "desktop:aqua"],
        expectText: /\/opt\/homebrew\/bin|Apple Silicon/,
      },
      {
        label: "Windows ARM64 Copilot+",
        env: {
          platform: "win32",
          arch: "arm64",
          distro: null,
          desktop: { compositor: "dwm", sessionType: "win32" },
          runtimeTraits: { isWsl: false, isContainer: false, isImmutableRoot: false, initSystem: "scm" },
          subsystems: ["pnp"],
        },
        expectIds: ["os:win32", "arch:arm64", "arch:arm64-win32", "desktop:dwm"],
        expectText: /win-shell-npu|DirectML/,
      },
      {
        label: "Linux ARM64 Debian/Ubuntu on WSL",
        env: {
          platform: "linux",
          arch: "arm64",
          distro: { id: "ubuntu", idLike: "debian", prettyName: "Ubuntu" },
          desktop: { compositor: "unknown", sessionType: "wayland" },
          runtimeTraits: { isWsl: true, isContainer: false, isImmutableRoot: false, initSystem: "systemd" },
          subsystems: [],
        },
        expectIds: ["os:linux", "arch:arm64", "arch:arm64-linux", "env:wsl", "distro:debian", "subsystem:systemd"],
        expectText: /WSL|\/mnt\/c\//,
      },
      {
        label: "Linux RISC-V Alpine inside Container",
        env: {
          platform: "linux",
          arch: "riscv64",
          distro: { id: "alpine", idLike: "", prettyName: "Alpine Linux" },
          desktop: { compositor: "unknown", sessionType: "headless" },
          runtimeTraits: { isWsl: false, isContainer: true, isImmutableRoot: false, initSystem: "openrc" },
          subsystems: [],
        },
        expectIds: ["os:linux", "arch:riscv64", "env:container", "distro:alpine", "desktop:headless"],
        expectText: /BusyBox|OpenRC|cgroup/,
      },
      {
        label: "Linux x64 NixOS + Niri",
        env: {
          platform: "linux",
          arch: "x64",
          distro: { id: "nixos", idLike: "", prettyName: "NixOS" },
          desktop: { compositor: "niri", sessionType: "wayland" },
          runtimeTraits: { isWsl: false, isContainer: false, isImmutableRoot: true, initSystem: "systemd" },
          subsystems: [],
        },
        expectIds: ["os:linux", "arch:x64", "env:immutable", "distro:nixos", "desktop:niri"],
        expectText: /\/run\/current-system\/sw\/bin|config\.kdl/,
      },
      {
        label: "Linux x64 Fedora + GNOME",
        env: {
          platform: "linux",
          arch: "x64",
          distro: { id: "fedora", idLike: "", prettyName: "Fedora" },
          desktop: { compositor: "mutter", sessionType: "wayland" },
          runtimeTraits: { isWsl: false, isContainer: false, isImmutableRoot: false, initSystem: "systemd" },
          subsystems: ["pipewire", "networkmanager"],
        },
        expectIds: ["os:linux", "arch:x64", "distro:fedora", "desktop:gnome", "subsystem:pipewire", "subsystem:networkmanager"],
        expectText: /SELinux|dconf|GSettings/,
      },
    ];

    for (const c of cases) {
      const g = resolveHostGuidance(c.env);
      for (const expectedId of c.expectIds) {
        assert.ok(g.matchedIds.includes(expectedId), `${c.label}: expected ${expectedId} in [${g.matchedIds.join(", ")}]`);
      }
      const txt = formatHostGuidanceForPrompt(c.env, { maxChars: 1800 });
      assert.ok(txt.length > 40 && txt.length <= 1800, `${c.label}: formatted length ${txt.length}`);
      assert.match(txt, c.expectText, `${c.label}: expected text match ${c.expectText}`);
    }

    const liveInfo = probeHostEnvironment();
    assert.ok(liveInfo.runtimeTraits && typeof liveInfo.runtimeTraits.initSystem === "string");
    assert.ok(Array.isArray(liveInfo.guidanceProfileIds) && liveInfo.guidanceProfileIds.length >= 2);
  });
});
