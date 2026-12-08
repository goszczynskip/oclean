// One trace from the plugin to the CLI: the server part runs each CLI call in a span of its own and
// hands it to the CLI in TRACEPARENT, so the command's span is that span's child, in the same local
// files; a failed call is logged by both, in that trace. What the window reports lands there too.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "vitest";
import { Effect, Exit, Schema } from "effect";
import { type CliOptions, logsDirOf, runCli } from "../plugin/src/cli.ts";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { installDiagnostics, logWindowError } from "../plugin/src/diagnostics.ts";
import { readSpans, recentErrors } from "../src/system/telemetry/read.ts";
import { parentFrom, traceparentOf } from "../src/system/telemetry/trace.ts";

// The unit tests run with diagnostics off (vitest.config.ts); these are about them.
process.env["OCLEAN_DIAGNOSTICS"] = "1";

describe("a trace from the plugin to the CLI", () => {
  test("TRACEPARENT is W3C trace context, read back as written", () => {
    const span = { traceId: "4bf92f3577b34da6a3ce929d0e0e4736", spanId: "00f067aa0ba902b7" };
    assert.equal(traceparentOf(span), "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01");
    assert.deepEqual(parentFrom({ TRACEPARENT: traceparentOf(span) }), span);
    assert.equal(parentFrom({ TRACEPARENT: "garbage" }), null);
    assert.equal(parentFrom({}), null);
  });

  test("the CLI's command span is the child of the plugin's call span", async () => {
    const home = mkdtempSync(join(tmpdir(), "oclean-propagation-"));
    const options: CliOptions = {
      node: process.execPath,
      main: resolve(import.meta.dirname, "../src/main.ts"),
      config: join(home, "missing.json"),
      place: { home: AbsolutePath.make(home) },
    };
    const logs = logsDirOf(options);
    const diagnostics = installDiagnostics(logs);
    const exit = await Effect.runPromiseExit(runCli(options, ["status"], Schema.Unknown));
    assert.ok(Exit.isFailure(exit), "there is no config: the call fails");
    diagnostics.flush();

    const spans = readSpans(logs);
    const call = spans.find((one) => one.service === "mac-cleanup-plugin");
    const command = spans.find((one) => one.service === "mac-cleanup-cli");
    assert.equal(call?.span.name, "cli status");
    assert.equal(command?.span.name, "cleanup status");
    assert.equal(command.span.traceId, call.span.traceId, "one trace");
    assert.equal(command.span.parentSpanId, call.span.spanId, "the command is the call's child");

    const errors = recentErrors(logs, 10);
    assert.deepEqual(
      errors
        .map((one) => [one.service, one.traceId])
        .toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
      [
        ["mac-cleanup-cli", call.span.traceId],
        ["mac-cleanup-plugin", call.span.traceId],
      ],
      "both sides logged the failure in that trace",
    );
    const said = errors.find((one) => one.service === "mac-cleanup-cli");
    assert.match(said?.stack ?? "", /ConfigMissing/);
    assert.match(said?.attributes["error.detail"] ?? "", /missing\.json/);

    // What the window reports lands in the same files.
    logWindowError({
      where: "the status",
      message: "no answer",
      stack: "Error: no answer\n  at x",
    });
    diagnostics.flush();
    const reported = recentErrors(logs, 1)[0];
    assert.equal(reported?.message, "window: the status: no answer");
    assert.equal(reported?.service, "mac-cleanup-plugin");
    assert.equal(reported?.stack, "Error: no answer\n  at x");
  });
});
