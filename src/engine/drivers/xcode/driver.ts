import { dirname } from "node:path";
import { Effect } from "effect";
import { AbsolutePath } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import type { Driver, FactsSchema } from "../../driver.ts";
import { decodeFacts, executeEffect, verifyWith } from "../../effects.ts";
import { Host } from "../../host.ts";
import type { ActionKind } from "../../ids.ts";
import { Report, RuleFacts, TrashContents } from "../../ruleActions.ts";
import { stillAsPlanned } from "../shared/recheck.ts";
import { discover, ID } from "./claims.ts";
import { listPairedBuilds, supportVerdicts } from "./deviceSupport.ts";
import { DeleteSimulator, EraseSimulator, SimulatorFacts } from "./simulatorActions.ts";
import {
  DeviceFSNote,
  NoteFacts,
  PlannedFacts,
  propose,
  SupportFacts,
  ToolchainFacts,
  TrashDerivedData,
  TrashDeviceSupport,
  TrashToolchain,
} from "./proposals.ts";
import { listSimulators } from "./simctl.ts";
import { listToolchains, toolchainsInUse, toolchainUse } from "./toolchains.ts";
import { identityOf } from "../manifest.ts";

const actions = new Map<ActionKind, FactsSchema>([
  [EraseSimulator, SimulatorFacts],
  [DeleteSimulator, SimulatorFacts],
  [DeviceFSNote, NoteFacts],
  [TrashDerivedData, PlannedFacts],
  [TrashDeviceSupport, SupportFacts],
  [TrashToolchain, ToolchainFacts],
  [TrashContents, RuleFacts],
  [Report, RuleFacts],
]);

const simulatorChanged = (action: ActionProposal) =>
  Effect.gen(function* () {
    const facts = yield* decodeFacts({ id: ID, actions }, action, SimulatorFacts).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (facts === null) return "its facts do not decode";
    const devices = yield* listSimulators;
    if (devices === null) return "simctl did not answer";
    const device = devices.find((found) => found.udid === facts.udid);
    if (device === undefined) return "it is already gone";
    if (device.name !== facts.name || device.folder !== action.targets[0]) {
      return "it changed since it was planned";
    }
    if (device.state !== "Shutdown") return `it is not shut down (${device.state})`;
    return device.lastUsedAt === facts.lastUsedAt ? null : "it was used since it was planned";
  });

const supportChanged = (action: ActionProposal) =>
  Effect.gen(function* () {
    const target = action.targets[0];
    const paired = yield* listPairedBuilds;
    if (paired === null) return "devicectl did not say which devices are paired";
    const names = yield* (yield* Host).list(AbsolutePath.make(dirname(target)));
    const verdict = supportVerdicts(names, paired).get(target.split("/").at(-1) ?? "");
    if (verdict === undefined) return "it is already gone";
    return verdict._tag === "Trash" ? null : `it is kept now: ${verdict.reason}`;
  });

const toolchainChanged = (action: ActionProposal) =>
  Effect.gen(function* () {
    const target = action.targets[0];
    const use = yield* toolchainUse;
    if (use === null) return "which toolchain is in use is unknown (xcrun did not answer)";
    const found = yield* listToolchains(AbsolutePath.make(dirname(target)));
    return toolchainsInUse(found, use).has(target) ? "it is the toolchain in use now" : null;
  });

// The kinds whose facts the tools re-check; every kind then checks its folder.
const rechecks = new Map([
  [EraseSimulator, simulatorChanged],
  [DeleteSimulator, simulatorChanged],
  [TrashDeviceSupport, supportChanged],
  [TrashToolchain, toolchainChanged],
]);

const recheck = (action: ActionProposal) =>
  Effect.gen(function* () {
    const own = rechecks.get(action.kind);
    const changed = own === undefined ? null : yield* own(action);
    return changed ?? (yield* stillAsPlanned(action));
  });

export const xcodeDriver: Driver = {
  ...identityOf("xcode"),
  platforms: ["darwin"],
  actions,
  // Each part is optional: without Xcode, its leftover folders are still
  // found; simulators and device checks need xcrun and simply stay out.
  availability: Effect.succeed({ _tag: "Available", version: "built-in" }),
  discover,
  propose,
  verify: (action, context) => verifyWith(action, context, recheck(action)),
  execute: (action) => executeEffect(ID, action),
};
