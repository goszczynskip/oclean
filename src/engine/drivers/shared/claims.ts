import { join, resolve } from "node:path";
import { Effect, Option } from "effect";
import { AbsolutePath } from "../../../domain/primitives.ts";
import type { Boundary, Claim, Evidence, OwnerRef, Strength } from "../../claim.ts";
import { Host } from "../../host.ts";
import type { DriverId } from "../../ids.ts";
import { pathOf } from "../../walker.ts";
import { realOf } from "./probes.ts";

export const owner = (driver: DriverId, key: string, label: string): OwnerRef => ({
  driver,
  key: key as OwnerRef["key"],
  label,
});

interface ClaimOf {
  readonly path: AbsolutePath;
  readonly owner: OwnerRef;
  readonly evidence: Evidence;
  readonly facet: string | null;
  readonly strength?: Strength;
  readonly boundary?: Boundary;
}

export const claimOf = (given: ClaimOf): Claim => ({
  path: given.path,
  owner: given.owner,
  strength: given.strength ?? (given.evidence._tag === "PathRule" ? "Rule" : "Exact"),
  evidence: [given.evidence],
  facet: given.facet,
  boundary: given.boundary ?? null,
});

export const under = (root: string, ...names: ReadonlyArray<string>) =>
  AbsolutePath.make(join(root, ...names));

// The paths directly inside `dir`; none when it cannot be read.
export const entriesOf = (dir: AbsolutePath) =>
  Effect.gen(function* () {
    const names = yield* (yield* Host).list(dir);
    return names.map((name) => under(dir, name));
  });

// $NAME when set, else the default folder; where it really is.
export const homeOf = (variable: string, fallback: AbsolutePath) =>
  Effect.gen(function* () {
    const set = (yield* Host).env(variable);
    const chosen = set === undefined || set === "" ? Option.none() : pathOf(resolve(set));
    return yield* realOf(Option.getOrElse(chosen, () => fallback));
  });
