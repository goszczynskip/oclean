// A dry run: no run, no measurement, no config revision, nothing changed on disk.
import { basename } from "node:path";
import { Effect } from "effect";
import { Refused } from "../errors.ts";
import { isAtOrUnder } from "../domain/paths.ts";
import { type AbsolutePath, Bytes } from "../domain/primitives.ts";
import type { ProjectDetail, ProjectStep, ProjectWorktree } from "../domain/project.ts";
import type { HoldRecord } from "../domain/records.ts";
import { categoryOf, needsConsent, type PlannedStep } from "../domain/step.ts";
import { knownBytes } from "../engine/action.ts";
import type { OwnedView } from "../engine/driver.ts";
import { ReposEnv } from "../engine/drivers/repos/env.ts";
import { mainOf } from "../engine/drivers/repos/model.ts";
import {
  type ProjectBreakdown,
  projectBreakdown,
  projectFacts,
} from "../engine/drivers/repos/project.ts";
import { nowSeconds } from "../system/clock.ts";
import { canonicalScope } from "../plan/projects.ts";
import { planSteps } from "../plan/drivers.ts";
import { Surveyed } from "../plan/surveyed.ts";
import { Store } from "../store/Store.ts";
import { describeSpec, short } from "../text/describe.ts";

// Holds on the project's repository or worktrees, by path, and on its
// branches, by `<repository>#<branch>`.
const holdsIn = (holds: ReadonlyArray<HoldRecord>, folders: ReadonlyArray<AbsolutePath>) =>
  holds.filter((hold) => {
    if (hold._tag === "Repo") return folders.includes(hold.path);
    if (hold._tag !== "Keyed" || hold.kind !== "Branch") return false;
    return folders.some((path) => hold.key.startsWith(`${path}#`));
  });

const sizeOf = (split: ProjectBreakdown, archive: number) => {
  const worktrees = [...split.worktrees.values()].reduce((total, bytes) => total + bytes, 0);
  const parts = [split.git, split.workingTree, worktrees, split.artifacts, archive];
  return {
    git: Bytes.make(split.git),
    workingTree: Bytes.make(split.workingTree),
    worktrees: Bytes.make(worktrees),
    artifacts: Bytes.make(split.artifacts),
    archive: Bytes.make(archive),
    total: Bytes.make(parts.reduce((total, bytes) => total + bytes, 0)),
  };
};

// The project's repos owner in the survey of a run over it.
const projectView = (path: AbsolutePath) =>
  Effect.gen(function* () {
    const scope = yield* canonicalScope({ _tag: "Project", path });
    const found = yield* (yield* Surveyed).survey(scope);
    const views = found.owned.filter((view) => view.owner.driver === "repos");
    const view = views.find(
      (one) =>
        isAtOrUnder(path, mainOf(one.owner)) ||
        one.claims.some(({ claim }) => isAtOrUnder(path, claim.path)),
    );
    if (view === undefined) {
      return yield* new Refused({
        message: `${short(path)} is in no repository under the scan roots`,
      });
    }
    return { view, scope, proposals: found.proposals };
  });

const worktreesOf = (view: OwnedView, split: ProjectBreakdown) =>
  Effect.gen(function* () {
    const listed = yield* (yield* ReposEnv).git
      .worktrees(mainOf(view.owner))
      .pipe(Effect.orElseSucceed(() => []));
    return [...split.worktrees].map(([path, bytes]): ProjectWorktree => ({
      path,
      branch: listed.find((worktree) => worktree.path === path)?.branch ?? null,
      bytes: Bytes.make(bytes),
    }));
  });

// Each step's bytes once: a worktree removed whole frees what is inside it,
// so a step inside such a worktree frees nothing more.
const freesOf = (steps: ReadonlyArray<PlannedStep>) => {
  const removed = steps.flatMap((step) =>
    step.spec._tag === "DriverAction" && step.spec.kind === "RemoveWorktree" ? [step.subject] : [],
  );
  return steps.map((step) => {
    const inside = removed.some(
      (folder) => folder !== step.subject && isAtOrUnder(step.subject, folder),
    );
    return { step, frees: inside ? 0 : knownBytes(step.spec.frees) };
  });
};

export const projectDetail = (path: AbsolutePath) =>
  Effect.gen(function* () {
    const now = yield* nowSeconds;
    const store = yield* Store;
    const { view, scope, proposals } = yield* projectView(path);
    const main = mainOf(view.owner);
    const planned = yield* planSteps({ scope, now });
    const split = projectBreakdown(view);
    const archive = (yield* store.presentArchives).get(main)?.bytes ?? 0;
    const steps = freesOf(planned.steps).map(({ step, frees }): ProjectStep => ({
      subject: step.subject,
      spec: step.spec,
      category: categoryOf(step.spec),
      consent: needsConsent(step.spec),
      description: describeSpec(step.spec),
      frees: Bytes.make(frees),
    }));
    const facts = yield* projectFacts(view, proposals);
    const worktrees = yield* worktreesOf(view, split);
    return {
      path: main,
      name: basename(main),
      takenAt: now,
      size: sizeOf(split, archive),
      reclaimableBytes: Bytes.make(steps.reduce((total, step) => total + step.frees, 0)),
      worktrees,
      mergedPrs: facts.mergedPrs,
      lastActivity: facts.lastActivity === 0 ? null : facts.lastActivity,
      steps,
      skipped: planned.skipped,
      holds: holdsIn(yield* store.activeHolds(now), [main, ...worktrees.map((one) => one.path)]),
    } satisfies ProjectDetail;
  });
