// What the local diagnostics (src/system/telemetry) say of a run: the traces that reached a step's
// act from the plugin's `cli apply`, read from the fixture's state folder.
import { setTimeout as delay } from "node:timers/promises";
import {
  readSpans,
  type SpanNode,
  traceOf,
  tracesTagged,
  type TraceView,
} from "../../src/system/telemetry/read.ts";

const flatten = (node: SpanNode): ReadonlyArray<SpanNode> => [
  node,
  ...node.children.flatMap((child) => flatten(child)),
];

const acts = (root: SpanNode) =>
  root.name === "cli apply" && flatten(root).some((one) => one.name === "act");

// The traces of a run's steps (tagged with the run) whose plugin call reached a step's act.
export const actingTraces = (logs: string): ReadonlyArray<TraceView> => {
  const spans = readSpans(logs);
  const runs = new Set(
    spans.flatMap(({ span }) =>
      span.attributes.filter((one) => one.key === "oclean.run").map((one) => one.value.stringValue),
    ),
  );
  return [...runs]
    .flatMap((run) => (run === undefined ? [] : tracesTagged(spans, "oclean.run", run)))
    .flatMap((id) => {
      const trace = traceOf(spans, id);
      return trace !== null && trace.roots.some(acts) ? [trace] : [];
    });
};

// The same, waited for: the server part writes what it buffered every 2 s.
export const waitForActingTraces = async (logs: string, timeoutMs = 15_000) => {
  const deadline = Date.now() + timeoutMs;
  let found = actingTraces(logs);
  while (found.length === 0 && Date.now() < deadline) {
    await delay(500);
    found = actingTraces(logs);
  }
  return found;
};
