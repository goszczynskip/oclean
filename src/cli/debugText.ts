// `cleanup debug` in words: errors with their stacks, span trees with timings, metric summaries.
import type {
  LoggedError,
  MetricSummary,
  Series,
  SpanNode,
  TraceView,
} from "../system/telemetry/read.ts";
import { human } from "../text/bytes.ts";
import type { DebugView } from "./debug.ts";

export const duration = (ms: number) => {
  if (ms < 1) return `${ms.toFixed(2)} ms`;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
  const minutes = Math.floor(ms / 60_000);
  return `${minutes} min ${Math.round((ms % 60_000) / 1000)} s`;
};

const when = (ms: number) => new Date(ms).toISOString().replace("T", " ").slice(0, 19);

const shortId = (id: string) => id.slice(0, 12);

const indent = (text: string, by: string) =>
  text
    .split("\n")
    .map((line) => `${by}${line}`)
    .join("\n");

const errorText = (error: LoggedError) => {
  const { args, command: _command, ...rest } = error.attributes;
  const head = `${when(error.at)}  ${error.severity}  ${error.service}  ${error.message}${
    error.traceId === null ? "" : `  (trace ${shortId(error.traceId)})`
  }`;
  const details = [
    ...(args === undefined ? [] : [`args: ${args}`]),
    ...Object.entries(rest).map(([key, value]) => `${key}: ${value}`),
    ...(error.stack === null ? [] : [error.stack]),
  ];
  return [head, ...details.map((line) => indent(line, "    "))].join("\n");
};

const SHOWN_ATTRIBUTES = [
  "oclean.run",
  "oclean.measure",
  "outcome",
  "probe",
  "reason",
  "stopped",
  "owner",
];

const spanLine = (node: SpanNode) => {
  const notes = SHOWN_ATTRIBUTES.flatMap((key) => {
    const value = node.attributes[key];
    return value === undefined ? [] : [`${key}=${value}`];
  });
  const failed = node.status === "error" ? [`✗ ${node.message ?? "failed"}`] : [];
  const service = node.service === "mac-cleanup-cli" ? "" : ` [${node.service}]`;
  return `${node.name}${service}  ${duration(node.durationMs)}  +${duration(node.offsetMs)}${[
    ...notes,
    ...failed,
  ]
    .map((note) => `  ${note}`)
    .join("")}`;
};

// More than this many siblings of one name are summed into one line after the slowest few.
const SIBLINGS = 4;

const groupedChildren = (children: ReadonlyArray<SpanNode>) => {
  const byName = new Map<string, Array<SpanNode>>();
  for (const child of children) byName.set(child.name, [...(byName.get(child.name) ?? []), child]);
  return children.flatMap((child): Array<SpanNode | string> => {
    const same = byName.get(child.name) ?? [];
    if (same.length <= SIBLINGS) return [child];
    if (same[0] !== child) return [];
    const slowest = same.toSorted((a, b) => b.durationMs - a.durationMs);
    const rest = slowest.slice(SIBLINGS - 1);
    const total = rest.reduce((sum, one) => sum + one.durationMs, 0);
    const failed = rest.filter((one) => one.status === "error").length;
    return [
      ...slowest.slice(0, SIBLINGS - 1),
      `… ${rest.length} more ${child.name} (${duration(total)} together${failed === 0 ? "" : `, ${failed} failed`})`,
    ];
  });
};

const treeLines = (node: SpanNode, prefix: string, last: boolean, top: boolean): Array<string> => {
  const own = top ? spanLine(node) : `${prefix}${last ? "└─ " : "├─ "}${spanLine(node)}`;
  const inner = top ? "" : `${prefix}${last ? "   " : "│  "}`;
  const children = groupedChildren(node.children);
  return [
    own,
    ...children.flatMap((child, at) => {
      const isLast = at === children.length - 1;
      if (typeof child === "string") return [`${inner}${isLast ? "└─ " : "├─ "}${child}`];
      return treeLines(child, inner, isLast, false);
    }),
  ];
};

const traceText = (trace: TraceView, trees: boolean) => {
  const status = trace.status === "error" ? "  ✗ failed" : "";
  const head = `${when(trace.startedAt)}  ${trace.name}  ${duration(trace.durationMs)}  trace ${trace.traceId}${status}`;
  if (!trees) return head;
  return [head, ...trace.roots.flatMap((root) => treeLines(root, "", true, true))].join("\n");
};

const attributesText = (attributes: Readonly<Record<string, string>>) =>
  Object.entries(attributes)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ") || "(all)";

const seriesText = (metric: MetricSummary, series: Series) => {
  const label = attributesText(series.attributes);
  if (series.count === null) {
    const value = metric.name === "oclean.step.freed" ? human(series.sum) : String(series.sum);
    return `${label}  ${value}`;
  }
  const mean = series.count === 0 ? 0 : series.sum / series.count;
  const range =
    series.min === null || series.max === null
      ? ""
      : `  min ${duration(series.min)}  max ${duration(series.max)}`;
  return `${label}  ${series.count}×  mean ${duration(mean)}${range}`;
};

const metricText = (metric: MetricSummary) =>
  [
    `${metric.name}${metric.description === null ? "" : ` — ${metric.description}`}`,
    ...metric.series.map((series) => `  ${seriesText(metric, series)}`),
  ].join("\n");

const section = (title: string, body: ReadonlyArray<string>, none: string) =>
  `${title}\n${body.length === 0 ? `  ${none}` : body.map((one) => indent(one, "  ")).join("\n")}`;

export const renderDebug = (view: DebugView) => {
  const parts = [`Diagnostics in ${view.logs} (kept 14 days or 200 MB; never sent anywhere)`];
  if (view.trees || view.traces.length > 0) {
    parts.push(
      section(
        view.trees ? "Traces" : "Recent commands",
        view.traces.map((trace) => traceText(trace, view.trees)),
        "no trace found",
      ),
    );
  }
  if (view.errors !== null) {
    parts.push(section("Errors and warnings", view.errors.map(errorText), "none"));
  }
  if (view.metrics !== null) {
    parts.push(section("Metrics", view.metrics.map(metricText), "none yet"));
  }
  return parts.join("\n\n");
};
