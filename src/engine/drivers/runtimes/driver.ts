// A version is uninstalled only with its manager's command, never while in use nor when the
// manager cannot say what is in use. mise decides for itself which versions no config uses
// (`mise prune`).
import { Effect, Schema } from "effect";
import type { AbsolutePath } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import type { Claim } from "../../claim.ts";
import type { Driver, DriverEnv, FactsSchema, OwnedView, SurveyContext } from "../../driver.ts";
import { executeEffect, verifyWith } from "../../effects.ts";
import { Host } from "../../host.ts";
import { ActionKind } from "../../ids.ts";
import { RuleFacts, TrashContents } from "../../ruleActions.ts";
import { claimOf } from "../shared/claims.ts";
import { freesOf, type Held, notProtected, proposalOf } from "../shared/proposals.ts";
import { stillAsPlanned } from "../shared/recheck.ts";
import { literalRuleClaims, ruleProposal } from "../shared/ruleClaims.ts";
import { ID, type Install, Manager, type Version } from "./install.ts";
import { asdfInstall, miseInstall, pyenvInstall, rustupInstall } from "./managers.ts";
import { nvmInstalls } from "./nvm.ts";
import { identityOf } from "../manifest.ts";

const UninstallRuntime = ActionKind.make("UninstallRuntime");
const PruneRuntimes = ActionKind.make("PruneRuntimes");
const UninstallFacts = Schema.Struct({ manager: Manager, version: Schema.String });
const PruneFacts = Schema.Struct({ manager: Manager });

export const installs = (home: AbsolutePath) =>
  Effect.all(
    [
      nvmInstalls(home),
      rustupInstall(home),
      pyenvInstall(home),
      asdfInstall(home),
      miseInstall(home),
    ],
    { concurrency: 5 },
  ).pipe(Effect.map((found) => found.flat()));

const facetOf = (install: Install, version: Version) => {
  if (install.active === null) return "unknown";
  return install.active.has(version.path) ? "inUse" : "installed";
};

const claimsOf = (install: Install): ReadonlyArray<Claim> => [
  claimOf({
    path: install.root,
    owner: install.owner,
    evidence: { _tag: "Name", name: install.manager, source: install.root },
    facet: "Manager",
  }),
  ...install.versions.map((version) =>
    claimOf({
      path: version.path,
      owner: install.owner,
      evidence: { _tag: "Name", name: version.label, source: install.manager },
      facet: facetOf(install, version),
    }),
  ),
];

const discover = (context: SurveyContext) =>
  Effect.gen(function* () {
    const found = yield* installs(context.home);
    return [
      ...found.flatMap((install) => claimsOf(install)),
      ...(yield* literalRuleClaims(context, ID)),
    ];
  });

const uninstallOf = (install: Install, version: Version, one: Held) => {
  if (install.active === null || install.active.has(version.path) || version.uninstall === null) {
    return null;
  }
  return proposalOf({
    owner: install.owner,
    kind: UninstallRuntime,
    target: version.path,
    effect: { _tag: "ToolCommand", argv: version.uninstall, cwd: null },
    frees: freesOf([one.own]),
    facts: { manager: install.manager, version: version.name },
    guards: [notProtected(version.path), { _tag: "NoOpenHandles", paths: [version.path] }],
    regenerates: "Redownloaded",
    why: `${version.label} (${install.manager}): not in use; ${install.manager} installs it again when a project asks for it.`,
  });
};

const pruneOf = (install: Install) =>
  install.prune === null
    ? []
    : [
        proposalOf({
          owner: install.owner,
          kind: PruneRuntimes,
          target: install.root,
          effect: { _tag: "ToolCommand", argv: install.prune, cwd: null },
          frees: { _tag: "Unknown" },
          facts: { manager: install.manager },
          guards: [notProtected(install.root), { _tag: "ToolAvailable", tool: install.manager }],
          risk: "Medium",
          regenerates: "Redownloaded",
          why: `${install.owner.label}: mise removes the versions no config it tracks uses (mise prune).`,
        }),
      ];

const propose = (owned: OwnedView, context: SurveyContext) =>
  Effect.gen(function* () {
    const install = (yield* installs(context.home)).find(
      (one) => one.owner.key === owned.owner.key,
    );
    if (install === undefined) {
      const found = yield* Effect.forEach(owned.claims, (one) =>
        ruleProposal(one, owned, context, ID),
      );
      return found.filter((proposal) => proposal !== null);
    }
    const uninstalls = install.versions.flatMap((version) => {
      const one = owned.claims.find((held) => held.claim.path === version.path);
      const proposal = one === undefined ? null : uninstallOf(install, version, one);
      return proposal === null ? [] : [proposal];
    });
    return [...uninstalls, ...pruneOf(install)];
  });

const uninstallChanged = (action: ActionProposal) =>
  Effect.gen(function* () {
    const install = (yield* installs((yield* Host).home)).find(
      (one) => one.owner.key === action.owner.key,
    );
    const version = install?.versions.find((one) => one.path === action.targets[0]);
    if (install === undefined || version === undefined) return "it is already gone";
    if (install.active === null)
      return `${install.manager} could not tell which versions are in use`;
    if (install.active.has(version.path)) return "it is in use now";
    if (version.uninstall === null) return `${install.manager} is not installed`;
    const same =
      action.effect._tag === "ToolCommand" &&
      action.effect.argv.join("\u0000") === version.uninstall.join("\u0000");
    return same ? null : "it changed since it was planned";
  });

const recheck = (action: ActionProposal): Effect.Effect<string | null, never, DriverEnv> => {
  if (action.kind === UninstallRuntime) return uninstallChanged(action);
  if (action.kind === PruneRuntimes) return Effect.succeed(null);
  return stillAsPlanned(action);
};

export const runtimesDriver: Driver = {
  ...identityOf("runtimes"),
  platforms: ["darwin", "linux"],
  actions: new Map<ActionKind, FactsSchema>([
    [UninstallRuntime, UninstallFacts],
    [PruneRuntimes, PruneFacts],
    [TrashContents, RuleFacts],
  ]),
  // Each manager is optional; one not installed simply claims nothing.
  availability: Effect.succeed({ _tag: "Available", version: "built-in" }),
  discover,
  propose,
  verify: (action, context) => verifyWith(action, context, recheck(action)),
  execute: (action) => executeEffect(ID, action),
};
