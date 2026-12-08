// Nested repositories are projects of their own: the deeper claim owns its folder. Lists and asks
// git; never sizes.
import { join } from "node:path";
import { Effect } from "effect";
import { AbsolutePath } from "../../../domain/primitives.ts";
import type { RunScope } from "../../../domain/records.ts";
import type { Claim, Evidence, OwnerRef } from "../../claim.ts";
import { Host } from "../../host.ts";
import { expandTilde } from "../../../domain/config.ts";
import { agentWorktreeHomes } from "../../rules/repos.ts";
import type { NodeId } from "../../ids.ts";
import { artifactsOf, toolOf } from "./artifacts.ts";
import { IGNORED_LIST, ignoredFacet, ignoredOf } from "./ignored.ts";
import type { ReposEnvApi } from "./env.ts";
import { Facet, Nodes, projectOwner, SCANNED } from "./model.ts";

const listed = (command: string, said: AbsolutePath): Evidence => ({
  _tag: "ToolReported",
  command,
  said,
});

interface Why {
  readonly evidence: readonly [Evidence, ...Array<Evidence>];
  readonly node: NodeId;
}

const claimOf = (owner: OwnerRef, path: AbsolutePath, facet: string, why: Why): Claim => ({
  path,
  owner,
  strength: "Exact",
  evidence: why.evidence,
  facet,
  boundary: null,
  node: why.node,
});

const entries = (dir: AbsolutePath) =>
  Effect.gen(function* () {
    const names = yield* (yield* Host).list(dir);
    return names.map((name) => AbsolutePath.make(join(dir, name)));
  });

// The folders in the agents' worktree homes that may be worktrees: <home>/<project>/<name>.
const agentWorktrees = (env: ReposEnvApi) =>
  Effect.gen(function* () {
    const homes = agentWorktreeHomes.map((home) => AbsolutePath.make(expandTilde(home, env.home)));
    const projects = yield* Effect.forEach(homes, entries);
    const candidates = yield* Effect.forEach(projects.flat(), entries);
    return candidates.flat();
  });

export interface Found {
  readonly mains: ReadonlyArray<AbsolutePath>;
  // Repositories and worktrees that get steps of their own.
  readonly scanned: ReadonlySet<AbsolutePath>;
}

// Every project's main repository, and which folders the scan found.
const findProjects = (env: ReposEnvApi, scope: RunScope) =>
  Effect.gen(function* () {
    const found = yield* env.findRepos;
    const named = scope._tag === "All" ? [] : [scope.path];
    const linked = [
      ...found.filter((repo) => repo.linked).map((repo) => repo.path),
      ...(yield* agentWorktrees(env)),
      ...named,
    ];
    const located = yield* Effect.forEach(linked, (path) => env.git.locate(path));
    const known = located.flatMap((one) => (one === null ? [] : [one]));
    const mains = new Set([
      ...found.filter((repo) => !repo.linked).map((repo) => repo.path),
      ...known.map((one) => one.main),
    ]);
    // A worktree scope's own worktree is looked at as if it was found.
    const own = scope._tag === "Worktree" ? known.filter((one) => one.root === named[0]) : [];
    return {
      mains: [...mains].toSorted(),
      scanned: new Set([
        ...found.map((repo) => repo.path),
        ...own.flatMap((one) => [one.root, one.main]),
      ]),
    } satisfies Found;
  });

const scannedEvidence = (path: AbsolutePath, found: Found): ReadonlyArray<Evidence> =>
  found.scanned.has(path) ? [listed(SCANNED, path)] : [];

const ARTIFACTS = "git ls-files -o -i --directory";

// A worktree's rebuildable folders: its dependencies by tool, its build output.
const rebuildableOf = (env: ReposEnvApi, owner: OwnerRef, root: AbsolutePath) =>
  Effect.gen(function* () {
    const dirs = yield* artifactsOf(env, root).pipe(Effect.orElseSucceed(() => []));
    return yield* Effect.forEach(dirs, (path) =>
      Effect.map(toolOf(path, root), (tool) => {
        const evidence = [listed(ARTIFACTS, path)] as const;
        return tool === null
          ? claimOf(owner, path, Facet.BuildProducts, { evidence, node: Nodes.artifacts(root) })
          : claimOf(owner, path, Facet.Dependencies, {
              evidence,
              node: Nodes.dependencies(root, tool),
            });
      }),
    );
  });

// A worktree's other ignored folders (no rule names them).
const ignoredClaims = (
  env: ReposEnvApi,
  owner: OwnerRef,
  root: AbsolutePath,
  skip: ReadonlySet<AbsolutePath>,
) =>
  Effect.map(ignoredOf(env, root, skip), (dirs) =>
    dirs.map((path) =>
      claimOf(owner, path, ignoredFacet(path), {
        evidence: [listed(IGNORED_LIST, path)],
        node: Nodes.ignored(root),
      }),
    ),
  );

// One project's claims; only its folder when git cannot list its worktrees.
const projectClaims = (env: ReposEnvApi, main: AbsolutePath, found: Found) =>
  Effect.gen(function* () {
    const owner = projectOwner(main);
    const repo = claimOf(owner, main, Facet.Repo, {
      evidence: [listed("git worktree list", main), ...scannedEvidence(main, found)],
      node: Nodes.worktree(main),
    });
    const worktrees = (yield* env.git.worktrees(main).pipe(Effect.orElseSucceed(() => [])))
      .filter((worktree) => !worktree.prunable)
      .map((worktree) => worktree.path);
    const present = yield* Effect.filter(worktrees, env.exists);
    const gitDir = AbsolutePath.make(join(main, ".git"));
    const git = (yield* env.exists(gitDir))
      ? [
          claimOf(owner, gitDir, Facet.Git, {
            evidence: [listed("git rev-parse --git-dir", gitDir)],
            node: Nodes.repo,
          }),
        ]
      : [];
    const linked = present.map((path) =>
      claimOf(owner, path, Facet.Worktree, {
        evidence: [listed("git worktree list", path), ...scannedEvidence(path, found)],
        node: Nodes.worktree(path),
      }),
    );
    const roots = [main, ...present];
    const rebuildable = yield* Effect.forEach(roots, (root) => rebuildableOf(env, owner, root));
    const skip = new Set(present);
    const ignored = yield* Effect.forEach(roots, (root) => ignoredClaims(env, owner, root, skip));
    return [repo, ...git, ...linked, ...rebuildable.flat(), ...ignored.flat()];
  });

export const discoverRepos = (env: ReposEnvApi, scope: RunScope) =>
  Effect.gen(function* () {
    const found = yield* findProjects(env, scope);
    const claims = yield* Effect.forEach(found.mains, (main) => projectClaims(env, main, found), {
      concurrency: 4,
    });
    return claims.flat();
  });
