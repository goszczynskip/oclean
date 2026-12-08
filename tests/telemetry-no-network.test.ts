// Law: diagnostics never leave the machine (owner decision 2026-12-05). No module builds a network
// exporter (Effect's OTLP exporters, OpenTelemetry SDKs), the diagnostics modules reach no network
// API, and a command run with every OTEL_* variable pointing at a collector sends it nothing while
// it writes its files locally.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import ts from "typescript";
import { describe, test } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");

const sources = (dir: string): ReadonlyArray<string> =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/u.test(name))
    .map((name) => join(dir, name));

const importsOf = (file: string) =>
  ts
    .preProcessFile(readFileSync(join(ROOT, file), "utf8"), true, true)
    .importedFiles.map(({ fileName }) => fileName);

// What could send something: exporters, OpenTelemetry's SDKs, HTTP clients.
const EXPORTERS = [
  /^effect\/unstable\/observability/u,
  /^@effect\/opentelemetry/u,
  /^@opentelemetry\//u,
  /^effect\/unstable\/http/u,
];

// What the diagnostics modules may not reach at all.
const NETWORK = [/^node:(http|https|http2|net|tls|dgram)$/u, /^undici/u, ...EXPORTERS];

const DIAGNOSTICS = [
  ...sources("src/system/telemetry"),
  "src/cli/diagnostics.ts",
  "plugin/src/diagnostics.ts",
];

const matching = (file: string, patterns: ReadonlyArray<RegExp>) =>
  importsOf(file)
    .filter((name) => patterns.some((pattern) => pattern.test(name)))
    .map((name) => `${file} imports ${name}`);

const callsTheNetwork = (file: string) =>
  /\bfetch\s*\(|XMLHttpRequest|WebSocket/u.test(readFileSync(join(ROOT, file), "utf8"))
    ? [`${file} calls the network`]
    : [];

const listening = (server: Server) =>
  new Promise<void>((done) => {
    server.listen(0, "127.0.0.1", done);
  });

describe("no diagnostics leave the machine", () => {
  test("no module of the program or the plugin imports a network exporter", () => {
    const offenders = [...sources("src"), ...sources("plugin/src")].flatMap((file) =>
      matching(file, EXPORTERS),
    );
    assert.deepEqual(offenders, []);
  });

  test("the diagnostics modules reach no network API", () => {
    const offenders = DIAGNOSTICS.flatMap((file) => [
      ...matching(file, NETWORK),
      ...callsTheNetwork(file),
    ]);
    assert.deepEqual(offenders, []);
    assert.ok(DIAGNOSTICS.length >= 8, `the diagnostics modules: ${DIAGNOSTICS.join(", ")}`);
  });

  test("a command told of a collector by every OTEL_* variable sends it nothing", async () => {
    const asked: Array<string> = [];
    const collector = createServer((request, response) => {
      asked.push(`${request.method} ${request.url}`);
      response.end();
    });
    await listening(collector);
    const address = collector.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const endpoint = `http://127.0.0.1:${port}`;
    const home = mkdtempSync(join(tmpdir(), "oclean-no-network-"));
    try {
      await promisify(execFile)(
        process.execPath,
        [join(ROOT, "src/main.ts"), "status", "--config", join(home, "missing.json")],
        {
          env: {
            ...process.env,
            OCLEAN_HOME: home,
            OCLEAN_DIAGNOSTICS: "1",
            OTEL_SDK_DISABLED: "false",
            OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
            OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `${endpoint}/v1/traces`,
            OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: `${endpoint}/v1/metrics`,
            OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${endpoint}/v1/logs`,
            OTEL_TRACES_EXPORTER: "otlp",
            OTEL_METRICS_EXPORTER: "otlp",
            OTEL_LOGS_EXPORTER: "otlp",
          },
        },
      ).catch(() => null);
      assert.deepEqual(asked, [], "the collector heard nothing");
      const written = readdirSync(join(home, ".local/state/mac-cleanup/logs")).toSorted();
      assert.deepEqual(
        written.map((name) => name.replace(/^\d{4}-\d{2}-\d{2}\./u, "")),
        ["logs.jsonl", "metrics.jsonl", "traces.jsonl"],
        "it wrote its diagnostics locally",
      );
    } finally {
      collector.close();
    }
  });
});
