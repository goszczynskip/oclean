// Claims the looked-at roots with the weakest strength, so any other claim inside wins
// (ownership.ts) and what is left is exactly the unclaimed bytes. Marks other filesystems mounted
// inside (CoreDevice's DeviceFS, OrbStack's share), as this run's mount table tells them
// (system/Places.ts), as Exclude. Proposes nothing to run.
import { dirname } from "node:path";
import { Effect, Schema } from "effect";
import { isStrictlyUnder } from "../../../domain/paths.ts";
import { AbsolutePath } from "../../../domain/primitives.ts";
import { actionId, type ActionProposal } from "../../action.ts";
import type { Claim, OwnerRef } from "../../claim.ts";
import type { Driver, FactsSchema, OwnedView } from "../../driver.ts";
import { executeEffect, verifyWith } from "../../effects.ts";
import { Host } from "../../host.ts";
import { ActionKind, OwnerKey } from "../../ids.ts";
import { ownerOf } from "../../ownership.ts";
import { bytesOf, type Largest, Walker } from "../../walker.ts";
import { identityOf } from "../manifest.ts";
import { Places } from "../../../system/Places.ts";

const IDENTITY = identityOf("residual");
const ID = IDENTITY.id;
const Unknown = ActionKind.make("UnknownFolder");
const CANDIDATES = 20;
const DEPTH = 3;

const OWNER: OwnerRef = {
  driver: ID,
  key: OwnerKey.make("unclaimed"),
  label: "Your files and app data",
};

const ELSEWHERE: OwnerRef = {
  ...OWNER,
  key: OwnerKey.make("elsewhere"),
  label: "Not on this disk",
};

// This user's folder in /private/var/folders: TMPDIR's parent
// (/var/folders/xx/yyyy/T → /private/var/folders/xx/yyyy).
export const ownTempRoot = (tmpdir?: string): AbsolutePath | null => {
  if (tmpdir === undefined) return null;
  const parent = dirname(tmpdir.replace(/\/+$/, ""));
  const real = parent.startsWith("/var/folders/") ? `/private${parent}` : parent;
  return real.startsWith("/private/var/folders/") ? AbsolutePath.make(real) : null;
};

const rootsOf = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const fixed = [AbsolutePath.make("/Applications"), AbsolutePath.make("/opt/homebrew")];
    const temp = ownTempRoot(host.env("TMPDIR"));
    const others = yield* Effect.filter([...fixed, ...(temp === null ? [] : [temp])], (path) =>
      host.exists(path),
    );
    return [home, ...others];
  });

const fallback = (path: AbsolutePath): Claim => ({
  path,
  owner: OWNER,
  strength: "Fallback",
  evidence: [{ _tag: "Fallback" }],
  facet: null,
  boundary: null,
});

const discover = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const places = yield* Places;
    const roots = yield* rootsOf(home);
    const inside = new Map(
      roots
        .flatMap((root) => places.mountsInside(root))
        .filter(({ path }) => !roots.includes(path))
        .map((mount) => [mount.path, mount] as const),
    );
    const excluded = [...inside.values()].map(({ path, fsType }): Claim => ({
      path,
      owner: ELSEWHERE,
      strength: "Exact",
      evidence: [{ _tag: "MountPoint", fsType }],
      facet: null,
      boundary: "Exclude",
    }));
    return [...roots.map((root) => fallback(root)), ...excluded];
  });

// Its bytes less the claims of others inside it (the outermost ones).
const ownBytes = (owned: OwnedView, { path, sized }: Largest) => {
  const foreign = [...owned.map.claims.values()].filter(
    (claim) => claim.owner.driver !== ID && isStrictlyUnder(claim.path, path),
  );
  const outer = foreign.filter(
    (claim) => !foreign.some((other) => isStrictlyUnder(claim.path, other.path)),
  );
  const held = outer.reduce((total, claim) => {
    const size = owned.sizeOf(claim.path);
    return total + (size === undefined ? 0 : bytesOf(size));
  }, 0);
  return Math.max(0, bytesOf(sized) - held);
};

const candidate = (path: AbsolutePath, bytes: number): ActionProposal => ({
  id: actionId(OWNER, Unknown, path),
  owner: OWNER,
  kind: Unknown,
  targets: [path],
  effect: { _tag: "ReportOnly", hint: "No driver knows this folder yet.", open: path },
  risk: "Low",
  regenerates: "Unknown",
  frees: { _tag: "Unknown" },
  facts: { bytes },
  guards: [],
  consent: "Automatic",
  why: "Unclaimed: tell us what it is, or teach a driver to own it.",
});

// The biggest folders whose owner is the residual: unknown candidates.
const propose = (owned: OwnedView) =>
  Effect.gen(function* () {
    if (owned.owner.key !== OWNER.key) return [];
    const walker = yield* Walker;
    const roots = owned.claims.map(({ claim }) => claim.path);
    const found = yield* Effect.forEach(roots, (root) =>
      walker.largest(root, DEPTH, CANDIDATES * 4),
    );
    const unclaimed = found
      .flat()
      .filter(({ path }) => ownerOf(owned.map, path)?.owner.driver === ID);
    // Only the outermost of nested candidates: ~/x, not also ~/x/y.
    const outer = unclaimed.filter(
      ({ path }) => !unclaimed.some((other) => isStrictlyUnder(path, other.path)),
    );
    return outer
      .map((one) => ({ path: one.path, bytes: ownBytes(owned, one) }))
      .filter((one) => one.bytes > 0)
      .toSorted((a, b) => b.bytes - a.bytes)
      .slice(0, CANDIDATES)
      .map(({ path, bytes }) => candidate(path, bytes));
  });

export const residualDriver: Driver = {
  ...IDENTITY,
  platforms: ["darwin", "linux"],
  actions: new Map<ActionKind, FactsSchema>([[Unknown, Schema.Struct({ bytes: Schema.Finite })]]),
  availability: Effect.succeed({ _tag: "Available", version: "built-in" }),
  discover: (context) => discover(context.home),
  propose,
  verify: (action, context) => verifyWith(action, context, Effect.succeed(null)),
  execute: (action) => executeEffect(ID, action),
};
