// Handed on as the CLI writes it (each schema's encoded side). The window imports these, so
// everything they reach is pure Schema: no Node.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { AppView as CliAppView, Candidate as CliCandidate } from "../../src/contract/config.ts";
import { VolumeJson } from "../../src/contract/measure.ts";
import { PreflightJson, StatusJson } from "../../src/contract/run.ts";
import { AppClosed as CliAppClosed, Ask as CliAsk } from "../../src/domain/ask.ts";
import { ConfigChange as CliConfigChange } from "../../src/domain/configDiff.ts";
import { ConfigFile } from "../../src/domain/configFile.ts";
import {
  MeasureStatus as CliMeasureStatus,
  MeasureView as CliMeasureView,
} from "../../src/domain/measure.ts";
import {
  ItemKept as CliItemKept,
  ItemNodeView,
  ItemView,
  ItemsView,
} from "../../src/domain/measureItem.ts";
import { ItemAction as CliItemAction } from "../../src/domain/ownerAction.ts";
import { MachineIdentity } from "../../src/domain/machineIdentity.ts";
import { RunScope as CliRunScope } from "../../src/domain/records.ts";
import { SafetyClass as CliSafetyClass } from "../../src/domain/safety.ts";
import { Decision as CliDecision, StepCategory as CliStepCategory } from "../../src/domain/step.ts";
import { ToolUsage as CliToolUsage } from "../../src/domain/toolUsage.ts";
import {
  NodeAt as CliNodeAt,
  NodeFacts as CliNodeFacts,
  subsumersOf,
} from "../../src/engine/graph.ts";
import { Selection as CliSelection } from "../../src/engine/selection.ts";
import { Stop as CliStop } from "../../src/engine/stops.ts";

// A shape as the CLI writes it.
export const wire = Schema.toEncoded;

// Which chosen actions a whole removal takes, as a run settles them: the
// window counts and sends by the CLI's one rule (pure, no Node).
export { subsumersOf };

// config.json as the window edits it: a draft may have no repos root yet (the
// first setup); the CLI refuses to save one without.
const repos = ConfigFile.fields.repos.fields;
export const Config = wire(
  Schema.Struct({
    ...ConfigFile.fields,
    repos: Schema.Struct({ ...repos, roots: Schema.Array(repos.archive_dir) }),
  }),
);
export type Config = typeof Config.Type;
export const ConfigChange = wire(CliConfigChange);
export type ConfigChange = typeof ConfigChange.Type;
export const StepCategory = wire(CliStepCategory);
export type StepCategory = typeof StepCategory.Type;
export const Decision = wire(CliDecision);
export type Decision = typeof Decision.Type;
export const RunScope = wire(CliRunScope);
export type RunScope = typeof RunScope.Type;
export const Status = wire(StatusJson);
export type Status = typeof Status.Type;
export const Candidate = wire(CliCandidate);
export type Candidate = typeof Candidate.Type;
export const AppView = wire(CliAppView);
export type AppView = typeof AppView.Type;
export const MeasureView = wire(CliMeasureView);
export type MeasureView = typeof MeasureView.Type;
export const MeasureStatus = wire(CliMeasureStatus);
export type MeasureStatus = typeof MeasureStatus.Type;
export const MeasureItems = wire(ItemsView);
export type MeasureItems = typeof MeasureItems.Type;
export const MeasureItem = wire(ItemView);
export type MeasureItem = typeof MeasureItem.Type;
export const ItemKept = wire(CliItemKept);
export type ItemKept = typeof ItemKept.Type;
export const ItemAction = wire(CliItemAction);
export type ItemAction = typeof ItemAction.Type;
export const ItemNode = wire(ItemNodeView);
export type ItemNode = typeof ItemNode.Type;
export const NodeFacts = wire(CliNodeFacts);
export type NodeFacts = typeof NodeFacts.Type;
export const NodeAt = wire(CliNodeAt);
export type NodeAt = typeof NodeAt.Type;
export const SafetyClass = wire(CliSafetyClass);
export type SafetyClass = typeof SafetyClass.Type;
export const MachineView = wire(MachineIdentity);
export type MachineView = typeof MachineView.Type;
export const ToolUsage = wire(CliToolUsage);
export type ToolUsage = typeof ToolUsage.Type;
export const Stop = wire(CliStop);
export type Stop = typeof Stop.Type;
export const Selection = wire(CliSelection);
export type Selection = typeof Selection.Type;
// What the window shows as an ask: the CLI's, or one it makes itself (a gate
// before a Clean), which has no driver or detail and may leave `primary` out.
type CliAskWire = Schema.Codec.Encoded<typeof CliAsk>;
export type AskOption = Omit<CliAskWire["options"][number], "primary"> & {
  readonly primary?: boolean;
};
export type Ask = Omit<CliAskWire, "driver" | "driverLabel" | "detail" | "options"> & {
  readonly driver: string | null;
  readonly driverLabel: string | null;
  readonly detail: string | null;
  readonly options: ReadonlyArray<AskOption>;
};
export type AskEffect = AskOption["effect"];
export type AskApp = NonNullable<Ask["apps"]>[number];
export const AppClosed = wire(CliAppClosed);
export type AppClosed = typeof AppClosed.Type;
export type AppOutcome = AppClosed["outcome"];
export type AskKind = Ask["kind"];
export const Asks = wire(PreflightJson);
export type Asks = typeof Asks.Type;
// The volume as Finder tells it now, before any measurement.
export const VolumeNow = wire(VolumeJson.members[0]);
export type VolumeNow = typeof VolumeNow.Type;

// What went wrong in the window, for the server part's diagnostics: where, what, and the stack.
export const WindowError = Schema.Struct({
  where: Schema.String,
  message: Schema.String,
  stack: Schema.NullOr(Schema.String),
});
export type WindowError = typeof WindowError.Type;
