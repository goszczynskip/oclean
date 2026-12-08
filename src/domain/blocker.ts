// Derived from a step's guards (engine/blockers.ts): one blocker per app or thing.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";

export const BlockerKind = Schema.Literals(["AppRunning", "SimulatorBooted", "ProcessRunning"]);
export type BlockerKind = typeof BlockerKind.Type;

export const ResolveAction = Schema.Literals(["QuitApp", "ShutdownSimulators"]);
export type ResolveAction = typeof ResolveAction.Type;

export const Resolve = Schema.Struct({ label: Schema.String, action: ResolveAction });
export type Resolve = typeof Resolve.Type;

// The blocker's id says what it is about: `app:<bundle id>`, `simulators`,
// `process:<name>`; the same thing is one blocker however many steps it holds.
export const BlockerId = Schema.Union([
  Schema.TemplateLiteral(["app:", Schema.String]),
  Schema.Literal("simulators"),
  Schema.TemplateLiteral(["process:", Schema.String]),
]);
export type BlockerId = typeof BlockerId.Type;

export const Blocker = Schema.Struct({
  id: BlockerId,
  kind: BlockerKind,
  // "Xcode is running", "A simulator is booted".
  label: Schema.String,
  resolve: Schema.NullOr(Resolve),
  // What the owner can do when nothing here resolves it: why quitting an app does not end it, and
  // where to turn it off.
  help: Schema.optionalKey(Schema.String),
  // An app's bundle, where it was seen running (for its icon); absent for anything else.
  bundle: Schema.optionalKey(Schema.String),
});
export type Blocker = typeof Blocker.Type;

// What a blocker's id names.
export type Blocked =
  | { readonly _tag: "App"; readonly bundleId: string }
  | { readonly _tag: "Simulators" }
  | { readonly _tag: "Process"; readonly name: string };

export const blockedBy = (id: BlockerId): Blocked => {
  if (id === "simulators") return { _tag: "Simulators" };
  if (id.startsWith("app:")) return { _tag: "App", bundleId: id.slice("app:".length) };
  return { _tag: "Process", name: id.slice("process:".length) };
};

export const appBlocker = (bundleId: string, name: string, bundle?: string): Blocker => ({
  id: `app:${bundleId}`,
  kind: "AppRunning",
  label: `${name} is running`,
  resolve: { label: `Quit ${name}`, action: "QuitApp" },
  ...(bundle === undefined ? {} : { bundle }),
});

export const simulatorBlocker = (booted: number): Blocker => ({
  id: "simulators",
  kind: "SimulatorBooted",
  label: booted === 1 ? "A simulator is booted" : `${booted} simulators are booted`,
  resolve: { label: "Shut down simulators", action: "ShutdownSimulators" },
});

export const processBlocker = (name: string): Blocker => ({
  id: `process:${name}`,
  kind: "ProcessRunning",
  label: `${name} is running`,
  resolve: null,
});
