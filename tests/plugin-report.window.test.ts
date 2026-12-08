// The window reports what goes wrong to its server part (gui/report.ts), which keeps it in the
// local diagnostics: a read that failed says where, what and its stack; a poll that keeps failing
// the same way is reported once, not every few seconds.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { createLoad } from "../plugin/src/gui/loadState.ts";
import { installReporter } from "../plugin/src/gui/report.ts";
import type { WindowError } from "../plugin/src/wire.ts";

const sent: Array<WindowError> = [];

const client = {
  rpc: () => ({
    reportError: (report: WindowError) => {
      sent.push(report);
      return Promise.resolve({ ok: true });
    },
  }),
} as unknown as Parameters<typeof installReporter>[0];

installReporter(client, "file:///plugin/gui.js");

describe("what goes wrong in the window", () => {
  test("a failed read is reported with where it was, what it said and its stack", async () => {
    const load = createLoad(() => Promise.reject(new Error("the CLI exited with 1")), "the status");
    await load.refresh();
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.where, "the status");
    assert.equal(sent[0]?.message, "the CLI exited with 1");
    assert.match(sent[0]?.stack ?? "", /the CLI exited with 1/);
    assert.equal(load.load()._tag, "Failed", "the read still says it failed");
  });

  test("a read that keeps failing the same way is reported once; another failure is reported", async () => {
    const before = sent.length;
    const load = createLoad(() => Promise.reject(new Error("no answer")), "the run");
    await load.refresh();
    await load.refresh();
    await load.refresh();
    assert.equal(sent.length, before + 1);
    const other = createLoad(() => Promise.reject(new Error("refused")), "the run");
    await other.refresh();
    assert.equal(sent.length, before + 2);
  });
});
