// Ignored is not rebuildable, so folders no rule names (`uploads/`, `data/`, `tmp/`) are never
// removed by default. Not the engine's Deeper mode: nothing else is offered for them. A name that
// looks like secrets or credentials is only reported.
import { join } from "node:path";
import { Effect, Option } from "effect";
import { isStrictlyUnder } from "../../../domain/paths.ts";
import { AbsolutePath } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import type { Claim } from "../../claim.ts";
import { Host } from "../../host.ts";
import { IGNORED_MIN_BYTES, IGNORED_TOP } from "../../rules/repos.ts";
import { isArtifact, looksSecret, rulesOf } from "./artifacts.ts";
import type { ProjectContext } from "./context.ts";
import type { ReposEnvApi } from "./env.ts";
import {
  encoded,
  Facet,
  IgnoredFacts,
  Kind,
  knownFrees,
  leftAlone,
  Nodes,
  proposal,
} from "./model.ts";
import { decodeFactsOption } from "../../effects.ts";

export const IGNORED_LIST = "git ls-files --others --ignored --exclude-standard --directory";

const git = (root: AbsolutePath, ...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    return yield* (yield* Host).run(["git", "-C", root, ...args]);
  });

// Nothing tracked inside: git lists no file under it.
const untracked = (root: AbsolutePath, dir: AbsolutePath) =>
  git(root, "ls-files", "--", dir).pipe(
    Effect.map((out) => out.trim() === ""),
    Effect.orElseSucceed(() => false),
  );

// Not a repository or worktree of its own.
const notRepository = (dir: AbsolutePath) =>
  Effect.gen(function* () {
    const names = yield* (yield* Host).list(dir);
    return !names.includes(".git");
  });

// The ignored directories of `root` holding no tracked file, that no rule
// names; `skip`: folders claimed otherwise (worktrees, nested repositories).
export const ignoredOf = (env: ReposEnvApi, root: AbsolutePath, skip: ReadonlySet<AbsolutePath>) =>
  Effect.gen(function* () {
    const listed = yield* git(root, ...IGNORED_LIST.split(" ").slice(1), "-z").pipe(
      Effect.orElseSucceed(() => ""),
    );
    const dirs = listed
      .split("\0")
      .filter((entry) => entry.endsWith("/"))
      .map((entry) => AbsolutePath.make(join(root, entry.slice(0, -1))))
      .filter((dir) => !skip.has(dir));
    const rules = rulesOf(yield* env.config);
    return yield* Effect.filter(dirs, (dir) =>
      Effect.gen(function* () {
        if (yield* isArtifact(dir, root, rules)) return false;
        return (yield* untracked(root, dir)) && (yield* notRepository(dir));
      }),
    );
  });

export const ignoredFacet = (dir: AbsolutePath) =>
  looksSecret(dir.split("/").at(-1) ?? "") ? Facet.IgnoredSecret : Facet.Ignored;

const LABEL = "ignored by git, not a known build folder — tick to remove";
const SECRET = "ignored by git and looks like it holds secrets or credentials; never removed";

const trashIgnored = (
  context: ProjectContext,
  root: AbsolutePath,
  { dir, bytes }: { readonly dir: AbsolutePath; readonly bytes: number },
  due: boolean,
) =>
  proposal({
    owner: context.owned.owner,
    kind: Kind.TrashIgnored,
    targets: [dir],
    effect: { _tag: "Trash", paths: [dir] },
    risk: "High",
    regenerates: "Unknown",
    frees: knownFrees(bytes),
    facts: encoded(IgnoredFacts, { root, plannedAt: context.now }),
    guards: [
      { _tag: "NotProtected", paths: [dir] },
      { _tag: "NotModifiedSince", paths: [dir], since: context.now },
    ],
    consent: "Required",
    why: `${dir.split("/").at(-1)}: ${LABEL}.`,
    // Ignored is not rebuildable: offered, never a light pick.
    preselect: false,
    node: { id: Nodes.ignored(root), whole: false },
    ...(due ? {} : { due: false }),
  });

// The biggest ignored-unknown folders of `root`, offered (or, for secrets,
// reported, when the repository is idle).
export const ignoredProposals = (context: ProjectContext, root: AbsolutePath, due = true) => {
  const sized = context.owned.claims
    .filter(({ claim }) => isIgnored(claim) && rootOf(context, claim.path) === root)
    .filter(({ own }) => own.bytes >= IGNORED_MIN_BYTES)
    .toSorted((a, b) => b.own.bytes - a.own.bytes)
    .slice(0, IGNORED_TOP);
  return sized.flatMap(({ claim, own }): ReadonlyArray<ActionProposal> => {
    if (claim.facet !== Facet.IgnoredSecret) {
      return [trashIgnored(context, root, { dir: claim.path, bytes: own.bytes }, due)];
    }
    return due ? [leftAlone(context.owned.owner, claim.path, SECRET)] : [];
  });
};

const isIgnored = (claim: Claim) =>
  claim.facet === Facet.Ignored || claim.facet === Facet.IgnoredSecret;

// The repository or worktree of the project that holds `path` nearest.
const rootOf = (context: ProjectContext, path: AbsolutePath) =>
  context.owned.claims
    .map(({ claim }) => claim)
    .filter((claim) => claim.facet === Facet.Repo || claim.facet === Facet.Worktree)
    .filter((claim) => isStrictlyUnder(path, claim.path))
    .toSorted((a, b) => b.path.length - a.path.length)[0]?.path;

// Still there, still ignored, still nothing tracked inside, not secrets.
export const recheckIgnored = (env: ReposEnvApi, action: ActionProposal) =>
  Effect.gen(function* () {
    const facts = decodeFactsOption(action, IgnoredFacts);
    if (Option.isNone(facts)) return "its facts do not decode";
    const [dir] = action.targets;
    const { root } = facts.value;
    if (looksSecret(dir.split("/").at(-1) ?? "")) return "it looks like it holds secrets";
    if (!(yield* env.exists(dir))) return "it no longer exists";
    const ignored = yield* git(root, "check-ignore", "-q", dir).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (!ignored) return "git no longer ignores it";
    return (yield* untracked(root, dir)) ? null : "it holds a tracked file";
  });
