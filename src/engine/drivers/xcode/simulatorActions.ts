// `simctl erase` resets the device's apps, data and settings and keeps it; `simctl delete` removes
// it. A device whose runtime is gone cannot boot again: deleting it is its only action.
import { Effect, Schema } from "effect";
import { EpochSeconds } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import type { OwnedView, SurveyContext } from "../../driver.ts";
import { ActionKind } from "../../ids.ts";
import {
  deeperThan,
  defaultMode,
  freesOf,
  type Held,
  type ModeFacts,
  notProtected,
  onlyChoice,
  proposalOf,
} from "../shared/proposals.ts";
import { OWNERS } from "./claims.ts";
import { listSimulators, type Simulator, simulatorDaysIn, simulatorDue } from "./simctl.ts";

export const EraseSimulator = ActionKind.make("EraseSimulator");
export const DeleteSimulator = ActionKind.make("DeleteSimulator");

export const SimulatorFacts = Schema.Struct({
  udid: Schema.String,
  name: Schema.String,
  runtime: Schema.String,
  lastUsedAt: Schema.NullOr(EpochSeconds),
  unavailable: Schema.Boolean,
});

// Below this, erasing frees too little to offer.
const ERASE_WORTH = 50_000_000;

interface Planned {
  readonly device: Simulator;
  readonly one: Held;
  readonly now: EpochSeconds;
  // xcode.simulator_days in force.
  readonly days: number;
}

// Deleting a device that still works loses more than erasing it.
const riskOf = (device: Simulator, kind: ActionKind) => {
  if (device.unavailable) return "Low";
  return kind === DeleteSimulator ? "High" : "Medium";
};

const whyOf = ({ device, days }: Planned, kind: ActionKind) => {
  const due = device.unavailable
    ? "its runtime is no longer installed"
    : `not used for ${days} days`;
  const effect =
    kind === EraseSimulator
      ? "erasing removes its apps, data and settings; the device stays, as new."
      : "deleting removes the device with its apps and data.";
  return `Simulator ${device.name} (${device.runtime}), ${due}: ${effect}`;
};

const command = (planned: Planned, kind: ActionKind, mode: ModeFacts) => {
  const { device, one, now } = planned;
  return proposalOf({
    owner: OWNERS.simulators,
    kind,
    target: device.folder,
    effect: {
      _tag: "ToolCommand",
      argv: ["xcrun", "simctl", kind === EraseSimulator ? "erase" : "delete", device.udid],
      cwd: null,
    },
    frees: freesOf([one.own]),
    facts: {
      udid: device.udid,
      name: device.name,
      runtime: device.runtime,
      lastUsedAt: device.lastUsedAt,
      unavailable: device.unavailable,
    },
    mode,
    guards: [
      notProtected(device.folder),
      { _tag: "ToolAvailable", tool: "xcrun" },
      { _tag: "NotModifiedSince", paths: [device.folder], since: now },
    ],
    risk: riskOf(device, kind),
    regenerates: "Lost",
    why: whyOf(planned, kind),
  });
};

export const proposalsFor = (planned: Planned): ReadonlyArray<ActionProposal> => {
  if (planned.device.unavailable) return [command(planned, DeleteSimulator, defaultMode)];
  if (planned.one.own.bytes < ERASE_WORTH) {
    return [command(planned, DeleteSimulator, onlyChoice)];
  }
  const erase = command(planned, EraseSimulator, defaultMode);
  return [erase, command(planned, DeleteSimulator, deeperThan(erase))];
};

export const simulatorProposals = (owned: OwnedView, context: SurveyContext) =>
  Effect.gen(function* () {
    const devices = (yield* listSimulators) ?? [];
    const { now } = context;
    const days = simulatorDaysIn(context);
    return owned.claims.flatMap((one) => {
      const device = devices.find((found) => found.folder === one.claim.path);
      return device !== undefined && simulatorDue(device, now, days)
        ? proposalsFor({ device, one, now, days })
        : [];
    });
  });
