import { needsConsent, type PlannedStep, type Step } from "../domain/step.ts";
import { type EpochSeconds, runRef, stepRef } from "../domain/primitives.ts";
import { formatConfigChange } from "../domain/configDiff.ts";
import type { AppSighting, HoldRecord } from "../domain/records.ts";
import { human } from "../text/bytes.ts";
import { date, describeSpec, outcomeWords, short } from "../text/describe.ts";
import type { Skipped } from "../plan/types.ts";
import type { AppKept, AppView } from "../workflows/apps.ts";
import type { Candidate } from "../workflows/discover.ts";
import type { StatusView } from "../workflows/status.ts";
import type { Kept, KeptApp } from "../workflows/keep.ts";
import type { ScanView } from "../workflows/scan.ts";
import type { RunView } from "../workflows/views.ts";
import { scopeWords, summaryLine } from "../workflows/messages.ts";
import type { MeasureView } from "../domain/measure.ts";
import type { ItemsView } from "../domain/measureItem.ts";
import type { ProjectDetail } from "../domain/project.ts";

const outcome = (step: Step): string => {
  const state = step.state;
  if (state._tag === "Failed") return `Failed: ${state.error}`;
  if (state._tag === "Invalidated") return `Invalidated: ${state.reason}`;
  if (state._tag === "Withdrawn") return `Withdrawn (${state.reason})`;
  if (state._tag === "Held") return `Asks you: ${state.reason}`;
  return state._tag;
};

const said = (step: Step) => {
  const words = step.state._tag === "Done" ? outcomeWords(step.state.outcome) : null;
  return words === null ? "" : ` (${words})`;
};

const stepLine = (step: Step) =>
  `  ${stepRef(step.no).padEnd(4)} ${outcome(step).padEnd(10)} ${short(step.subject)}: ${describeSpec(step.spec)}${said(step)}`;

const plannedLine = (step: PlannedStep) =>
  `  ${needsConsent(step.spec) ? "asks " : "auto "} ${short(step.subject)}: ${describeSpec(step.spec)}`;

const appLine = (app: AppSighting) =>
  `  ${short(app.path)} — ${app.lastUsed === null ? `no usage data (installed or updated ${date(app.modified)})` : `last used ${date(app.lastUsed)}`}`;

const expiry = (until: EpochSeconds | null) =>
  until === null ? "for good" : `until ${date(until)}`;

const heldThing = (hold: HoldRecord) => {
  if (hold._tag === "Repo") return short(hold.path);
  if (hold._tag === "App") return `${hold.label ?? hold.bundleId} (${hold.bundleId})`;
  return `${hold.kind} ${hold.label ?? hold.key}`;
};

const holdLine = (hold: HoldRecord) =>
  `  ${heldThing(hold)} ${expiry(hold.until)}, by ${hold.origin}`;

const skippedLine = (skipped: Skipped) => `  ${short(skipped.path)}: ${skipped.reason}`;

const section = <A>(title: string, items: ReadonlyArray<A>, line: (item: A) => string) =>
  items.length === 0 ? [] : ["", `${title} (${items.length})`, ...items.map((item) => line(item))];

export const renderRun = (view: RunView) => {
  const now = view.run.createdAt;
  const scope = scopeWords(view.run.scope);
  return [
    `Run ${runRef(view.run.id)} of ${new Date(now * 1000).toISOString()}${scope}: ${view.status}`,
    summaryLine(view),
    ...section(
      "config.json changed since this run was planned",
      view.configDiff,
      (change) => `  ${formatConfigChange(change)}`,
    ),
    ...section("Steps", view.steps, (step) => stepLine(step)),
    ...(view.status === "AwaitingConsent"
      ? ["", `Approve: cleanup apply --continue ${runRef(view.run.id)} --approve <step>…`]
      : []),
  ].join("\n");
};

export const renderScan = (scan: ScanView) => {
  const open = scan.openRun;
  const waiting =
    open?.status === "AwaitingConsent"
      ? open.steps.filter(
          (step) => step.state._tag === "Proposed" || step.state._tag === "Approved",
        )
      : [];
  return [
    `apply would plan ${scan.planned.length} steps; nothing has been changed.`,
    ...section("Planned (auto runs at once, asks waits for consent)", scan.planned, (step) =>
      plannedLine(step),
    ),
    ...section(
      open === null ? "Open run" : `Awaiting consent in ${runRef(open.run.id)}`,
      waiting,
      (step) => stepLine(step),
    ),
    ...section("Kept", scan.holds, holdLine),
    ...section("Not archived", scan.skipped, skippedLine),
    ...section("Apps not opened for a long time", scan.apps, appLine),
  ].join("\n");
};

export const renderKept = (kept: Kept) =>
  [
    `Kept ${short(kept.path)} ${expiry(kept.until)}.`,
    ...(kept.restoredFrom === null ? [] : [`Restored from ${short(kept.restoredFrom)}.`]),
    ...(kept.archiveDeleted ? ["Its archive was deleted."] : []),
    ...(kept.withdrawn > 0 ? [`Withdrew ${kept.withdrawn} steps of the open run.`] : []),
  ].join("\n");

export const renderKeptApp = (kept: KeptApp) =>
  [
    `Kept ${kept.label ?? kept.bundleId} (${kept.bundleId}) ${expiry(kept.until)}.`,
    ...(kept.withdrawn > 0 ? [`Withdrew ${kept.withdrawn} steps of the open run.`] : []),
  ].join("\n");

export const renderDiscovery = (candidates: ReadonlyArray<Candidate>) =>
  candidates
    .flatMap((found) => [
      `${short(found.path)}: ${found.repos} repositories, ${found.idle} idle`,
      ...found.folders.map(
        (folder) => `  ${short(folder.path)}: ${folder.repos} repositories, ${folder.idle} idle`,
      ),
    ])
    .join("\n");

export const renderStatus = (view: StatusView) => {
  const running = view.running ? "A cleanup is running now." : "No cleanup is running.";
  const latest = view.latest;
  if (latest === null) return `${running}\nThere are no runs yet.`;
  const waiting =
    latest.awaiting > 0
      ? `; ${latest.awaiting} steps wait for consent (${human(latest.frees)}), ${latest.decided} decided`
      : "";
  return `${running}\nNewest run: ${latest.ref} of ${date(latest.createdAt)}, ${latest.status}${waiting}.`;
};

const keptMark = (kept: AppKept | null) => {
  if (kept === null) return "";
  if (kept._tag === "Config") return "kept in config";
  return kept.until === null ? "kept for good" : `kept until ${date(kept.until)}`;
};

export const renderApps = (apps: ReadonlyArray<AppView>) =>
  apps
    .map((app) => {
      const used = app.lastUsed === null ? "never seen used" : `last used ${date(app.lastUsed)}`;
      const marks = [app.unused ? "unused" : "", keptMark(app.kept)].filter((mark) => mark !== "");
      return `${app.name}: ${human(app.bytes)}, ${used}${marks.length > 0 ? ` [${marks.join(", ")}]` : ""}`;
    })
    .join("\n");

const categoryLine = (category: MeasureView["categories"][number]) => {
  const notes = category.notes.length === 0 ? "" : ` (${category.notes.join("; ")})`;
  const status = category.status === "Complete" ? "" : ` [${category.status}]`;
  return `  ${category.category.padEnd(11)} ${human(category.bytes).padStart(9)}, ${human(category.reclaimableBytes)} reclaimable${status}${notes}`;
};

const projectLine = (project: MeasureView["projects"][number]) =>
  `  ${short(project.path)}: ${human(project.bytes)}, ${human(project.reclaimableBytes)} reclaimable, ` +
  `${project.worktrees} worktrees${project.mergedPrs > 0 ? `, ${project.mergedPrs} merged PRs` : ""}`;

// "432.6 GB used of 494.4 GB · 61.8 GB available (+ 8.5 GB the system can purge)."
const volumeLine = (volume: MeasureView["volume"]) => {
  if (volume === null) return "The volume could not be read.";
  const purgeable =
    volume.purgeableBytes > 0 ? ` (+ ${human(volume.purgeableBytes)} the system can purge)` : "";
  return (
    `${human(volume.usedBytes)} used of ${human(volume.totalBytes)} · ` +
    `${human(volume.availableBytes)} available${purgeable}.`
  );
};

// What the categories leave of the used space: the owner's files and app data.
const restLine = (view: MeasureView) =>
  view.volume === null
    ? []
    : [
        `${human(Math.max(0, view.volume.usedBytes - view.measuredBytes))} is your files and app data ` +
          "(documents, photos, iCloud, apps' own data), never cleaned.",
      ];

export const renderVolume = (volume: MeasureView["volume"]) => volumeLine(volume);

export const renderMeasure = (view: MeasureView | null) => {
  if (view === null) return "Nothing has been measured yet: run cleanup measure.";
  const took = ` in ${view.durationSeconds} s`;
  return [
    `Measured ${date(view.takenAt)}${took}. ${volumeLine(view.volume)}`,
    `${human(view.measuredBytes)} measured, ${human(view.reclaimableBytes)} reclaimable now.`,
    ...restLine(view),
    ...section("Categories", view.categories, categoryLine),
    ...section("Projects", view.projects, projectLine),
  ].join("\n");
};

const itemLine = (item: ItemsView["items"][number]) => {
  const marks = [
    item.reclaimableBytes > 0 ? `${human(item.reclaimableBytes)} reclaimable` : "",
    item.potentialBytes > 0 ? `${human(item.potentialBytes)} if enabled` : "",
    item.kept === null ? "" : "kept",
    item.detail ?? "",
  ].filter((mark) => mark !== "");
  return `  ${human(item.bytes).padStart(9)}  ${item.label}${marks.length > 0 ? ` (${marks.join(", ")})` : ""}`;
};

export const renderItems = (view: ItemsView | null) => {
  if (view === null) return "Nothing has been measured yet: run cleanup measure.";
  if (view.items.length === 0) return `${view.category}: no items in the newest measurement.`;
  return [`${view.category}, measured ${date(view.takenAt)}:`, ...view.items.map(itemLine)].join(
    "\n",
  );
};

const projectStepLine = (step: ProjectDetail["steps"][number]) =>
  `  ${step.consent ? "asks " : "auto "} ${short(step.subject)}: ${step.description}`;

const worktreeLine = (worktree: ProjectDetail["worktrees"][number]) =>
  `  ${short(worktree.path)}${worktree.branch === null ? "" : ` (${worktree.branch})`}: ${human(worktree.bytes)}`;

export const renderProject = (view: ProjectDetail) => {
  const size = view.size;
  const active = view.lastActivity === null ? "" : `, last active ${date(view.lastActivity)}`;
  return [
    `${short(view.path)}: ${human(size.total)}, ${human(view.reclaimableBytes)} reclaimable now${active}.`,
    `  .git ${human(size.git)}, files ${human(size.workingTree)}, worktrees ${human(size.worktrees)}, ` +
      `rebuildable ${human(size.artifacts)}, archive ${human(size.archive)}`,
    ...(view.mergedPrs > 0 ? [`  ${view.mergedPrs} merged pull requests`] : []),
    ...section("Worktrees", view.worktrees, worktreeLine),
    ...section("A run over this project would", view.steps, projectStepLine),
    ...section("Skipped", view.skipped, skippedLine),
    ...section("Kept", view.holds, holdLine),
  ].join("\n");
};
