import { Effect, Option, Schema } from "effect";
import { isAtOrUnder } from "../../../domain/paths.ts";
import { type AbsolutePath, EpochSeconds, PrNumber } from "../../../domain/primitives.ts";
import type { ProjectFacts } from "../../../domain/measure.ts";
import { type ActionProposal, isDue, knownBytes } from "../../action.ts";
import type { OwnedView } from "../../driver.ts";
import { reposEnv } from "./env.ts";
import { Facet, isRebuildable, Kind, mainOf, REPOS } from "./model.ts";

export interface ProjectBreakdown {
  readonly main: AbsolutePath;
  readonly git: number;
  readonly workingTree: number;
  readonly worktrees: ReadonlyMap<AbsolutePath, number>;
  readonly artifacts: number;
  // Ignored by git, no rule naming it (secrets-like included).
  readonly ignored: number;
  // False when some size was a lower bound or could not be read.
  readonly complete: boolean;
}

const sum = (values: ReadonlyArray<number>) => values.reduce((total, value) => total + value, 0);

const ownOf = (view: OwnedView, facet: string) =>
  view.claims.filter(({ claim }) => claim.facet === facet);

const rebuildableOf = (view: OwnedView) =>
  view.claims.filter(({ claim }) => isRebuildable(claim.facet));

export const projectBreakdown = (view: OwnedView): ProjectBreakdown => ({
  main: mainOf(view.owner),
  git: sum(ownOf(view, Facet.Git).map(({ own }) => own.bytes)),
  workingTree: sum(ownOf(view, Facet.Repo).map(({ own }) => own.bytes)),
  worktrees: new Map(ownOf(view, Facet.Worktree).map(({ claim, own }) => [claim.path, own.bytes])),
  artifacts: sum(rebuildableOf(view).map(({ own }) => own.bytes)),
  ignored: sum(
    [...ownOf(view, Facet.Ignored), ...ownOf(view, Facet.IgnoredSecret)].map(
      ({ own }) => own.bytes,
    ),
  ),
  complete: view.total.complete && view.total.unreadable.length === 0,
});

interface ProjectReclaim {
  readonly repo: number;
  readonly worktrees: number;
  readonly artifacts: number;
}

const artifactsUnder = (view: OwnedView, folder: AbsolutePath) =>
  sum(
    rebuildableOf(view)
      .filter(({ claim }) => isAtOrUnder(claim.path, folder))
      .map(({ own }) => own.bytes),
  );

const removedWhole = (proposals: ReadonlyArray<ActionProposal>) => {
  const largest = new Map<AbsolutePath, number>();
  for (const one of proposals) {
    if (one.kind !== Kind.RemoveWorktree) continue;
    const [path] = one.targets;
    largest.set(path, Math.max(largest.get(path) ?? 0, knownBytes(one.frees)));
  }
  return largest;
};

const removesRebuildable = (one: ActionProposal) =>
  one.kind === Kind.RemoveArtifacts || one.kind === Kind.RemoveDependencies;

// What the project's proposals free, by part, each byte once.
export const projectReclaim = (
  view: OwnedView,
  proposals: ReadonlyArray<ActionProposal>,
): ProjectReclaim => {
  const mine = proposals.filter(
    (one) => one.owner.driver === REPOS && one.owner.key === view.owner.key && isDue(one),
  );
  const whole = removedWhole(mine);
  const inside = (path: AbsolutePath) =>
    [...whole.keys()].some((folder) => isAtOrUnder(path, folder));
  const removed = [...whole].map(([path, frees]) => {
    const artifacts = Math.min(frees, artifactsUnder(view, path));
    return { artifacts, rest: frees - artifacts };
  });
  const others = mine.filter((one) => one.kind !== Kind.RemoveWorktree && !inside(one.targets[0]));
  const freed = (kind: string) =>
    sum(others.filter((one) => one.kind === kind).map((one) => knownBytes(one.frees)));
  return {
    repo: sum(others.filter((one) => !removesRebuildable(one)).map((one) => knownBytes(one.frees))),
    worktrees: sum(removed.map((one) => one.rest)),
    artifacts:
      freed(Kind.RemoveArtifacts) +
      freed(Kind.RemoveDependencies) +
      sum(removed.map((one) => one.artifacts)),
  };
};

// The distinct merged pull requests the proposals clean up after.
const Numbered = Schema.NullOr(Schema.Struct({ number: PrNumber }));
const decodePr = Schema.decodeUnknownOption(
  Schema.Struct({ pr: Schema.optionalKey(Numbered), mergedPr: Schema.optionalKey(Numbered) }),
);

const mergedPrs = (proposals: ReadonlyArray<ActionProposal>) =>
  new Set(
    proposals.flatMap((one) => {
      const facts = decodePr(one.facts);
      if (Option.isNone(facts)) return [];
      const number = facts.value.pr?.number ?? facts.value.mergedPr?.number;
      return number === undefined ? [] : [number];
    }),
  ).size;

// The project's facts: its worktrees, merged pull requests and the newest
// activity in its folders (null when git could tell for none of them).
export const projectFacts = (view: OwnedView, proposals: ReadonlyArray<ActionProposal>) =>
  Effect.gen(function* () {
    const env = yield* reposEnv;
    const main = mainOf(view.owner);
    const worktrees = ownOf(view, Facet.Worktree).map(({ claim }) => claim.path);
    const times = yield* Effect.forEach([main, ...worktrees], (path) =>
      env.git.facts(path).pipe(
        Effect.map((facts) => facts.lastActivity),
        Effect.orElseSucceed(() => 0),
      ),
    );
    const mine = proposals.filter(
      (one) => one.owner.key === view.owner.key && one.kind !== Kind.LeftAlone && isDue(one),
    );
    return {
      path: main,
      worktrees: worktrees.length,
      mergedPrs: mergedPrs(mine),
      lastActivity: EpochSeconds.make(Math.max(0, ...times)),
    } satisfies ProjectFacts;
  });
