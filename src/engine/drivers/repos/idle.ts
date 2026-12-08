// Only repositories the scan found get steps of their own. What is not due yet is offered all the
// same (`due: false`): no run plans it; the owner chooses it in a measurement.
import { Effect } from "effect";
import { basename, join } from "node:path";
import { AbsolutePath, Bytes } from "../../../domain/primitives.ts";
import { Host } from "../../host.ts";
import { runningReason } from "../../protection.ts";
import type { RepoFacts } from "../../../domain/step.ts";
import type { ActionProposal } from "../../action.ts";
import type { Worktree } from "../../../system/Git.ts";
import {
  archive,
  gitGc,
  pruneWorktrees,
  offered,
  removeLayer,
  removeWorktree,
  trashRepo,
} from "./actions.ts";
import { artifactsIn, claimAt, grossOf, type ProjectContext, scannedHere } from "./context.ts";
import { type Nested, nestedIn, nestedWords, withNested } from "./nested.ts";
import { ignoredProposals } from "./ignored.ts";
import { Kind, leftAlone, toolOfNode } from "./model.ts";
import {
  archiveBlocker,
  archiveIsStale,
  gcIsDue,
  isKept,
  keptBy,
  matchesDeleteRule,
} from "./policy.ts";
import { keptReason, WITHHELD, withheld } from "../../withheld.ts";

const staleWorktree = (context: ProjectContext, worktree: Worktree) =>
  Effect.gen(function* () {
    const { env, config, now, main } = context;
    if (!(yield* env.exists(worktree.path))) return [];
    if (isKept(worktree.path, config, context.holds)) return [];
    const facts = yield* context.facts(worktree.path);
    const due = now - facts.lastActivity >= config.worktreeAge;
    const branchOnRemote =
      worktree.branch === null ? false : yield* env.git.branchOnRemote(main, worktree.branch);
    return [
      removeWorktree(
        context.owned.owner,
        worktree.path,
        {
          facts,
          mainRepo: main,
          branch: worktree.branch,
          branchOnRemote,
          bytes: Bytes.make(grossOf(context, worktree.path)),
          mergedPr: null,
        },
        due,
      ),
    ];
  });

export const worktreeProposals = (context: ProjectContext, listed: ReadonlyArray<Worktree>) =>
  Effect.gen(function* () {
    const prune =
      context.covers(context.main) && listed.some((worktree) => worktree.prunable)
        ? [pruneWorktrees(context.owned.owner, context.main)]
        : [];
    const live = listed.filter((worktree) => !worktree.prunable && context.covers(worktree.path));
    const stale = yield* Effect.forEach(live, (worktree) => staleWorktree(context, worktree));
    return [...prune, ...stale.flat()];
  });

interface Root {
  readonly path: AbsolutePath;
  readonly linked: boolean;
  readonly linkedWorktrees: number;
  readonly facts: RepoFacts;
}

// The root's rebuildable folders, one removal per layer (its node): each
// tool's dependencies, and the build artifacts.
const layersOf = (context: ProjectContext, root: Root, due: boolean) => {
  const found = artifactsIn(context, root.path);
  return [...Map.groupBy(found, (one) => one.node ?? "")].flatMap(([, mine]) => {
    const [first, ...rest] = mine;
    if (first === undefined) return [];
    const tool = first.dependencies ? toolOfNode(first.node ?? "") : null;
    const artifacts = [first, ...rest].map(({ path, bytes }) => ({ path, bytes }));
    const facts = {
      root: root.path,
      facts: root.facts,
      artifacts: [artifacts[0]!, ...artifacts.slice(1)],
    } as const;
    return [removeLayer(context.owned.owner, { facts, tool, due }, context.now)];
  });
};

const GC_OFFERED = "git packs its objects and drops the unreachable ones now.";

const cleaning = (context: ProjectContext, root: Root, due: boolean) =>
  Effect.gen(function* () {
    const owner = context.owned.owner;
    const remove = layersOf(context, root, due);
    const lastGc = (yield* context.env.lastGc).get(root.path);
    const gcDue = due && gcIsDue(lastGc, context.now, context.config);
    const gc = root.linked
      ? []
      : [
          gcDue
            ? gitGc(owner, root.path, root.facts)
            : offered(gitGc(owner, root.path, root.facts), `${basename(root.path)}: ${GC_OFFERED}`),
        ];
    const freed = artifactsIn(context, root.path).reduce((sum, one) => sum + one.bytes, 0);
    return { proposals: [...remove, ...gc], freed };
  });

// A submodule's working tree: its `.git` is a file, and git keeps its history
// in the parent's .git (`.git/modules/<name>`); a linked worktree's `.git` is
// a file too, but it is never a main repository.
const isSubmodule = (root: Root) =>
  Effect.gen(function* () {
    if (root.linked) return false;
    const found = yield* (yield* Host).stat(AbsolutePath.make(join(root.path, ".git")));
    return found?.kind === "file";
  });

export const SUBMODULE = "a submodule: its history is in the parent repository's .git";

// Why the root is not removed: the project's own removal withheld for its
// main repository (shown on its Remove repo), left alone for a linked one.
const blocked = (context: ProjectContext, root: Root, reason: string) =>
  root.linked
    ? leftAlone(context.owned.owner, root.path, reason)
    : withheld({ owner: context.owned.owner, kind: WITHHELD.repos, target: root.path, reason });

const disposal = (context: ProjectContext, root: Root, freed: number, nested: Nested) =>
  Effect.gen(function* () {
    const { env, config, owned } = context;
    // An archive of it would not hold its history, and trashing it breaks
    // the parent: it goes with its parent, never alone.
    if (yield* isSubmodule(root)) return [blocked(context, root, SUBMODULE)];
    const around = { linked: root.linked, linkedWorktrees: root.linkedWorktrees };
    const blocker = archiveBlocker(root.path, around, config);
    if (blocker !== null) return [blocked(context, root, blocker)];
    if (nested._tag === "Blocked") return [blocked(context, root, nested.reason)];
    const safety = withNested(yield* env.git.safety(root.path), nested);
    // The archive leaves the rebuildable folders out; the Trash takes them
    // with the rest (a run of it drops their own removals: engine/stops.ts).
    const bytes = Bytes.make(Math.max(0, grossOf(context, root.path) - freed));
    const facts = { facts: root.facts, safety, bytes: Bytes.make(grossOf(context, root.path)) };
    const naming = (one: ActionProposal) => ({ ...one, why: `${one.why}${nestedWords(nested)}` });
    const along = nested._tag === "Together" ? nested.repos : [];
    if (matchesDeleteRule(root.path, config)) {
      return [naming(trashRepo(owned.owner, root.path, facts, { archived: false, nested: along }))];
    }
    const made = (yield* env.archives).get(root.path);
    const archived = made !== undefined && !archiveIsStale(made, root.facts);
    return [
      ...(archived
        ? []
        : [archive(owned.owner, root.path, { facts: root.facts, bytes }, config.archiveDir)]),
      trashRepo(owned.owner, root.path, facts, { archived: true, nested: along }),
    ].map((one) => naming(one));
  });

const ARCHIVE_OFFERED =
  "archived now (without its rebuildable directories); the original may go after.";

// Archiving (and trashing the original) before the repository is idle long
// enough: offered, what was left alone not reported; a withheld removal
// stays, its reason holds at any age.
const earlyDisposal = (context: ProjectContext, root: Root, freed: number, nested: Nested) =>
  Effect.map(disposal(context, root, freed, nested), (proposals) =>
    proposals
      .filter((one) => one.kind !== Kind.LeftAlone)
      .map((one) => {
        if (one.kind === WITHHELD.repos) return one;
        const why =
          one.kind === Kind.Archive ? `${basename(root.path)}: ${ARCHIVE_OFFERED}` : one.why;
        return offered(one, why);
      }),
  );

const rootProposals = (context: ProjectContext, root: Root) =>
  Effect.gen(function* () {
    // The running cleanup's own checkout (or one holding it): nothing in it is removed, its
    // build output and dependencies are what runs (engine/protection.ts PR4); its removal is
    // shown withheld, with why.
    const running = runningReason(root.path, context.running);
    if (running !== null) return [blocked(context, root, running)];
    const idle = context.now - root.facts.lastActivity;
    const due = idle >= context.config.artifactAge;
    const cleaned = yield* cleaning(context, root, due);
    const kept = keptBy(root.path, context.config, context.holds);
    if (kept !== null) {
      return [
        ...cleaned.proposals,
        ...(root.linked ? [] : [blocked(context, root, keptReason("repos", kept))]),
      ];
    }
    const ignored = ignoredProposals(context, root.path, due);
    // Due only when the repositories inside it are idle too.
    const nested = yield* nestedIn(context, root.path);
    const archiving =
      idle >= context.config.archiveAge && (nested._tag === "Blocked" || nested.idle)
        ? yield* disposal(context, root, cleaned.freed, nested)
        : yield* earlyDisposal(context, root, cleaned.freed, nested);
    return [...cleaned.proposals, ...ignored, ...archiving];
  });

// A linked worktree the scan did not find (an agent's), of a project it did:
// its layers are offered, nothing else.
const layersOnly = (context: ProjectContext, path: AbsolutePath) =>
  Effect.map(context.facts(path), (facts) =>
    layersOf(context, { path, linked: true, linkedWorktrees: 0, facts }, false),
  );

// The repositories of the project the scan found (the main one and linked
// worktrees under the scan roots), each in the scope, with its own steps.
export const repoProposals = (context: ProjectContext, listed: ReadonlyArray<Worktree>) =>
  Effect.gen(function* () {
    const live = listed.filter((worktree) => !worktree.prunable);
    const roots = [
      { path: context.main, linked: false },
      ...live.map((worktree) => ({ path: worktree.path, linked: true })),
    ].filter((root) => context.covers(root.path) && claimAt(context, root.path) !== undefined);
    const mainScanned = scannedHere(context, context.main);
    const proposed = yield* Effect.forEach(roots, (root) =>
      Effect.gen(function* () {
        if (!scannedHere(context, root.path)) {
          return mainScanned ? yield* layersOnly(context, root.path) : [];
        }
        const facts = yield* context.facts(root.path);
        const linkedWorktrees = root.linked ? 0 : listed.length;
        return yield* rootProposals(context, { ...root, linkedWorktrees, facts });
      }).pipe(
        Effect.catchTag("CommandFailed", (error) =>
          Effect.succeed([leftAlone(context.owned.owner, root.path, error.message)]),
        ),
      ),
    );
    return proposed.flat() satisfies ReadonlyArray<ActionProposal>;
  });
