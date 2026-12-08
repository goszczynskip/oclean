// A repository with repositories inside its folder (owner report 2026-12-05: ~/Documents/ChatGPT/
// onewill holds brand-hub, so its removal was withheld): removed together when each nested one
// could go by itself (a submodule goes with it: its history is in the outer .git), the removal
// naming them, and due only when each is idle too; else withheld, naming the one that keeps it.
// Laws: tests/engine-repos-nested.test.ts (N1, N2)
import { basename, join } from "node:path";
import { Effect } from "effect";
import { isAtOrUnder } from "../../../domain/paths.ts";
import { AbsolutePath } from "../../../domain/primitives.ts";
import type { Safety } from "../../../domain/step.ts";
import { Host } from "../../host.ts";
import { keptReason } from "../../withheld.ts";
import { folders, type ProjectContext } from "./context.ts";
import { Facet, isScanned, mainOf } from "./model.ts";
import { keptBy } from "./policy.ts";

export type Nested =
  // Each goes with the outer one: their paths, what keeps their history, and whether each is idle
  // past the archive age too (else the removal is only offered, never due).
  | {
      readonly _tag: "Together";
      readonly repos: ReadonlyArray<AbsolutePath>;
      readonly safety: Safety;
      readonly idle: boolean;
    }
  // One of them may not go: the outer one is withheld with this reason.
  | { readonly _tag: "Blocked"; readonly reason: string };

const NONE: Nested = {
  _tag: "Together",
  repos: [],
  safety: { hasRemote: true, unpushedCommits: 0 },
  idle: true,
};

// A submodule's working tree: its `.git` is a file (a linked worktree's too, but that is no Repo).
const isSubmodule = (path: AbsolutePath) =>
  Effect.gen(function* () {
    const found = yield* (yield* Host).stat(AbsolutePath.make(join(path, ".git")));
    return found?.kind === "file";
  });

// Why a nested repository could not go by itself; null when it could.
const ownBlocker = (context: ProjectContext, root: AbsolutePath, path: AbsolutePath) =>
  Effect.gen(function* () {
    const claim = context.owned.map.claims.get(path);
    if (claim?.facet === Facet.Worktree && !isAtOrUnder(mainOf(claim.owner), root)) {
      return `a worktree of ${basename(mainOf(claim.owner))}`;
    }
    const kept = keptBy(path, context.config, context.holds);
    if (kept !== null) return keptReason("repos", kept);
    if (claim?.facet !== Facet.Repo || (yield* isSubmodule(path))) return null;
    const listed = yield* context.env.git.worktrees(path);
    return listed.some((one) => !one.prunable) ? "has linked worktrees" : null;
  }).pipe(Effect.catchTag("CommandFailed", () => Effect.succeed("could not list its worktrees")));

// Each nested repository's history: whether it is elsewhere too, and whether it is idle.
const standing = (context: ProjectContext, repos: ReadonlyArray<AbsolutePath>) =>
  Effect.forEach(repos, (path) =>
    Effect.gen(function* () {
      const safety = yield* context.env.git.safety(path);
      const facts = yield* context.facts(path);
      return { safety, idle: context.now - facts.lastActivity >= context.config.archiveAge };
    }).pipe(
      Effect.catchTag("CommandFailed", () =>
        Effect.succeed({ safety: { hasRemote: false, unpushedCommits: 0 }, idle: false }),
      ),
    ),
  );

// The repositories the scan found inside `root`'s folder, and whether they may go with it.
export const nestedIn = (context: ProjectContext, root: AbsolutePath) =>
  Effect.gen(function* () {
    const inside = folders(context.owned.map)
      .filter((claim) => isScanned(claim) && claim.path !== root && isAtOrUnder(claim.path, root))
      .map((claim) => claim.path)
      .toSorted();
    if (inside.length === 0) return NONE;
    for (const path of inside) {
      const why = yield* ownBlocker(context, root, path);
      if (why !== null) {
        const reason = `contains a nested repository, ${basename(path)}: ${why}`;
        return { _tag: "Blocked", reason } satisfies Nested;
      }
    }
    const repos = inside.filter((path) => context.owned.map.claims.get(path)?.facet === Facet.Repo);
    const each = yield* standing(context, repos);
    return {
      _tag: "Together",
      repos: inside,
      safety: {
        hasRemote: each.every((one) => one.safety.hasRemote),
        unpushedCommits: each.reduce((sum, one) => sum + one.safety.unpushedCommits, 0),
      },
      idle: each.every((one) => one.idle),
    } satisfies Nested;
  });

// The outer repository's safety with its nested ones': everything is elsewhere only when it is so
// for each.
export const withNested = (own: Safety, nested: Nested): Safety =>
  nested._tag === "Together"
    ? {
        hasRemote: own.hasRemote && nested.safety.hasRemote,
        unpushedCommits: own.unpushedCommits + nested.safety.unpushedCommits,
      }
    : own;

// What a removal of the outer one says of the nested ones it takes.
export const nestedWords = (nested: Nested) =>
  nested._tag === "Together" && nested.repos.length > 0
    ? ` With the repositories inside it: ${nested.repos.map((path) => basename(path)).join(", ")}.`
    : "";
