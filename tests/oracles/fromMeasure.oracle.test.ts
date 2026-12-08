// A run from a measurement (laws F1–F3): on a measured world of two folders
// (each cleared, or a worktree removed, or removed whole as the Deeper way,
// with a report-only notice or not), any choice of actions and stops, any
// time later, on this machine or another, with the config changed or not,
// the run is exactly what the selection stands for, it remembers the
// measurement, every step of it waits for the owner (decided at once only
// when the choice says all it needs), the decided ones act unless the run is
// held, and a measurement too old, of another machine or config, or missing,
// is refused with no run made. config.json counts by what it means: written again with its keys
// and lists in another order, it is the same config.
import { array, boolean, constantFrom, nat, record } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import { Effect, Exit } from "effect";
import { MachineId } from "../../src/domain/machineIdentity.ts";
import { AbsolutePath, MeasureSnapshotId } from "../../src/domain/primitives.ts";
import { applyFromMeasure } from "../../src/workflows/fromMeasure.ts";
import { measure } from "../../src/workflows/measure.ts";
import { latestRun } from "../../src/workflows/views.ts";
import { fakeDriver } from "../support/drivers.ts";
import { HOME, measured } from "../support/constants.ts";
import { configFile, makeWorld, START } from "../support/world.ts";

const HOUR = 3600;
const FOLDERS = ["tool", "other"] as const;
const ELSEWHERE = { id: MachineId.make("mac:ELSEWHERE"), label: "another mac" };
// What a measurement that is not there is called: the one measured, plus this.
const NOT_THERE = 1000;

type PickKind = "clear" | "remove" | "Safe" | "Deeper" | "unknown" | "notice";

interface Plan {
  readonly deeper: boolean;
  // The Default way removes a worktree that had uncommitted changes.
  readonly worktree: boolean;
  // Each folder also has a report-only notice.
  readonly notice: boolean;
  readonly picks: ReadonlyArray<{
    readonly kind: PickKind;
    readonly folder: "tool" | "other";
  }>;
  readonly hoursLater: number;
  readonly configChanged: boolean;
  // config.json written again with the same meaning: its keys and its lists in another order.
  readonly configRewritten: boolean;
  // The run is started on another machine than the one measured.
  readonly otherMachine: boolean;
  // The run names a measurement that is not there.
  readonly missing: boolean;
  readonly confirmAll: boolean;
  // Also confirm the other folder's removal, chosen or not.
  readonly confirmOther: boolean;
  readonly discard: boolean;
  readonly hold: boolean;
}

const pickArb = record({
  kind: constantFrom<PickKind>("clear", "remove", "Safe", "Deeper", "unknown", "notice"),
  folder: constantFrom(...FOLDERS),
});

const historyArb = record({
  deeper: boolean(),
  worktree: boolean(),
  notice: boolean(),
  picks: array(pickArb, { maxLength: 4 }),
  hoursLater: nat(30),
  configChanged: boolean(),
  configRewritten: boolean(),
  otherMachine: boolean(),
  missing: boolean(),
  confirmAll: boolean(),
  confirmOther: boolean(),
  discard: boolean(),
  hold: boolean(),
});

const pathOf = (key: string) => AbsolutePath.make(`${HOME}/Library/Caches/${key}`);
const kindOf = (plan: Plan) => (plan.worktree ? "RemoveWorktree" : "ClearCache");
const clear = (plan: Plan, key: string) => `devToolData/${key}/${kindOf(plan)}/${pathOf(key)}`;
const remove = (key: string) => `devToolData/${key}/Remove/${pathOf(key)}`;
const notice = (key: string) => `devToolData/${key}/Notice/${pathOf(key)}`;

const itemOf = (plan: Plan, pick: Plan["picks"][number]) => {
  if (pick.kind === "clear") return clear(plan, pick.folder);
  if (pick.kind === "remove") return remove(pick.folder);
  if (pick.kind === "notice") return notice(pick.folder);
  if (pick.kind === "unknown") return `devToolData/${pick.folder}/Gone/x`;
  return { owner: `devToolData/${pick.folder}`, stop: pick.kind };
};

const drive = async (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const env = await makeWorld();
  try {
    env.world.file = { ...env.world.file, sources: { caches: true } };
    env.world.engine.drivers = [
      fakeDriver(
        "devToolData",
        FOLDERS.map((key) => ({ path: pathOf(key), key })),
        {
          deeper: plan.deeper,
          notice: plan.notice,
          ...(plan.worktree ? { kind: "RemoveWorktree", facts: { facts: { dirty: true } } } : {}),
        },
      ),
    ];
    for (const key of FOLDERS) env.world.engine.sizes.set(pathOf(key), measured(5_000));
    // Moved to the Trash or deleted outright (engine/disposal.ts; tests/disposal.test.ts judges
    // which): either way, acted on.
    const acted: Array<AbsolutePath> = [];
    env.world.engine.host = { home: HOME, trashed: acted, removed: acted };
    const view = await env.run(measure);
    await env.at(START + plan.hoursLater * HOUR);
    if (plan.configRewritten) {
      const file = env.world.file;
      await env.setConfig({
        apps: { ...file.apps, keep: file.apps.keep.toReversed() },
        repos: { ...file.repos, roots: [...file.repos.roots].toReversed() as never },
      });
    }
    if (plan.configChanged) await env.setConfig({ apps: { unused_days: 400 } });
    if (plan.otherMachine) env.world.machine = ELSEWHERE;
    const chosen = {
      snapshot: MeasureSnapshotId.make(view.snapshot + (plan.missing ? NOT_THERE : 0)),
      select: plan.picks.map((pick) => itemOf(plan, pick)),
      confirmDestructive: plan.confirmAll
        ? ("All" as const)
        : plan.confirmOther
          ? [remove("other")]
          : [],
      discardChanges: plan.discard,
      hold: plan.hold,
    };
    const exit = await env.run(Effect.exit(applyFromMeasure(chosen)));
    const run = await env.run(latestRun);
    const states = (made: typeof run) => (made?.steps ?? []).map((step) => step.state._tag);
    observe("run", {
      // What the command answered: the run as it stands, or nothing.
      answered: Exit.isSuccess(exit) ? states(exit.value) : null,
      stands: Exit.isSuccess(exit) ? states(run) : null,
      refused: Exit.isFailure(exit),
      why: Exit.isFailure(exit) ? String(exit.cause) : null,
      snapshot: view.snapshot,
      from: run?.run.snapshot ?? null,
      steps: (run?.steps ?? []).map((step) => ({
        action: step.spec.kind === undefined ? null : idOf(step),
        state: step.state._tag,
      })),
      trashed: env.world.engine.host.trashed?.length ?? 0,
    });
  } finally {
    await env.dispose();
  }
};

const idOf = (step: {
  readonly spec: { readonly kind: string; readonly targets?: ReadonlyArray<string> };
  readonly subject: string;
}) => `devToolData/${keyOf(step.subject)}/${step.spec.kind}/${step.subject}`;

const keyOf = (subject: string) => subject.slice(subject.lastIndexOf("/") + 1);

// ---- the model ------------------------------------------------------------------------

// What each pick stands for (the devToolData stops: Safe clears, Deeper
// removes when offered; a notice by id), or null for one the measurement
// lacks.
const standsFor = (plan: Plan, pick: Plan["picks"][number]): ReadonlyArray<string> | null => {
  if (pick.kind === "unknown") return null;
  if (pick.kind === "notice") return plan.notice ? [notice(pick.folder)] : null;
  if (pick.kind === "remove") return plan.deeper ? [remove(pick.folder)] : null;
  // Without a Deeper way the Deeper stop repeats Safe: the owner has none.
  if (pick.kind === "Deeper") return plan.deeper ? [remove(pick.folder)] : null;
  return [clear(plan, pick.folder)];
};

// Why a run is refused, in the order the owner meets it: nothing chosen, no
// such measurement, something the measurement lacks, a measurement too old,
// of another machine or of another config, a notice that runs nothing, a
// confirmation of what is not chosen.
const refusalOf = (
  plan: Plan,
  each: ReadonlyArray<ReadonlyArray<string> | null>,
  ids: ReadonlyArray<string>,
  snapshot: number,
) => {
  if (plan.picks.length === 0) return "choose what to clean (--select)";
  if (plan.missing) return `there is no measurement ${snapshot + NOT_THERE}`;
  if (each.some((one) => one === null)) return `measurement ${snapshot}: `;
  if (plan.hoursLater > 24) {
    return `measurement ${snapshot} is ${plan.hoursLater} h old, older than 24 h: measure again`;
  }
  if (plan.otherMachine)
    return `measurement ${snapshot} was taken on another machine: measure again`;
  // Said with what changed; written another way, it is the same config.
  if (plan.configChanged)
    return `config.json changed since measurement ${snapshot} was taken (apps.unused_days: ${configFile.apps.unused_days} -> 400): measure again`;
  const idle = ids.filter((id) => id.includes("/Notice/"));
  if (idle.length > 0)
    return `${idle.join(", ")} runs nothing from this measurement: measure again`;
  const stray = !plan.confirmAll && plan.confirmOther && !ids.includes(remove("other"));
  return stray ? `--confirm-destructive ${remove("other")} needs it selected` : null;
};

const expected = (plan: Plan, snapshot: number) => {
  const each = plan.picks.map((pick) => standsFor(plan, pick));
  const ids = [...new Set(each.flatMap((one) => one ?? []))];
  const why = refusalOf(plan, each, ids, snapshot);
  const both = (id: string) =>
    FOLDERS.some(
      (key) =>
        ids.includes(clear(plan, key)) &&
        ids.includes(remove(key)) &&
        (id === clear(plan, key) || id === remove(key)),
    );
  const confirmed = (id: string) =>
    plan.confirmAll || (plan.confirmOther && id === remove("other"));
  // A worktree that had uncommitted changes goes only with the owner's
  // agreement to lose them; --discard-changes says nothing of the rest.
  const agreed = (id: string) => !id.includes("/RemoveWorktree/") || plan.discard;
  const decided = (id: string) =>
    !both(id) && (!id.includes("/Remove/") || confirmed(id)) && agreed(id);
  // Unless held, what is decided acts at once: it goes to the Trash.
  const acted = (id: string) => decided(id) && !plan.hold;
  const stateOf = (id: string) => {
    if (acted(id)) return "Done";
    return decided(id) ? "Approved" : "Proposed";
  };
  return {
    refused: why !== null,
    why,
    from: why === null ? snapshot : null,
    steps: why === null ? ids.map((id) => ({ action: id, state: stateOf(id) })) : [],
    trashed: why === null ? ids.filter((id) => acted(id)).length : 0,
  };
};

const sorted = (steps: ReadonlyArray<{ action: string; state: string }>) =>
  steps.map((one) => `${one.action} ${one.state}`).toSorted();

const both: Plan = {
  deeper: true,
  worktree: false,
  notice: false,
  picks: [
    { kind: "clear", folder: "tool" },
    { kind: "remove", folder: "tool" },
    { kind: "Deeper", folder: "other" },
  ],
  hoursLater: 1,
  configChanged: false,
  configRewritten: false,
  otherMachine: false,
  missing: false,
  confirmAll: true,
  confirmOther: false,
  discard: false,
  hold: true,
};

// Both ways of one item, a Deeper stop, each refusal, a dirty worktree, and
// a run that acts.
const FIXED: ReadonlyArray<{ readonly name: string; readonly history: Plan }> = [
  { name: "both ways of one item wait; a Deeper stop removes", history: both },
  { name: "unconfirmed removals wait", history: { ...both, confirmAll: false } },
  { name: "older than the bound: refused", history: { ...both, hoursLater: 25 } },
  { name: "exactly the bound: allowed", history: { ...both, hoursLater: 24 } },
  { name: "the config changed: refused", history: { ...both, configChanged: true } },
  {
    name: "the config written another way (lists reordered): allowed",
    history: { ...both, configRewritten: true },
  },
  { name: "another machine: refused", history: { ...both, otherMachine: true } },
  { name: "no such measurement: refused", history: { ...both, missing: true } },
  {
    name: "a notice runs nothing: refused",
    history: { ...both, notice: true, picks: [{ kind: "notice", folder: "tool" }] },
  },
  {
    name: "confirming what is not chosen: refused",
    history: {
      ...both,
      confirmAll: false,
      confirmOther: true,
      picks: [{ kind: "clear", folder: "tool" }],
    },
  },
  { name: "nothing chosen: refused", history: { ...both, picks: [] } },
  {
    name: "discarding changes no step here can lose changes nothing",
    history: { ...both, discard: true },
  },
  {
    name: "a dirty worktree waits without the agreement to lose its changes",
    history: { ...both, worktree: true, picks: [{ kind: "Safe", folder: "tool" }] },
  },
  {
    name: "a dirty worktree goes with the agreement, and acts unheld",
    history: {
      ...both,
      worktree: true,
      discard: true,
      hold: false,
      picks: [
        { kind: "Safe", folder: "tool" },
        { kind: "Deeper", folder: "other" },
      ],
    },
  },
];

interface Seen {
  readonly answered: ReadonlyArray<string> | null;
  readonly stands: ReadonlyArray<string> | null;
  readonly refused: boolean;
  readonly why: string | null;
  readonly snapshot: number;
  readonly from: number | null;
  readonly steps: ReadonlyArray<{ action: string; state: string }>;
  readonly trashed: number;
}

const judge = (plan: Plan, seen: Seen) => {
  const want = expected(plan, seen.snapshot);
  return (
    differs(
      "run",
      "F2 a refusal says why: nothing chosen, no such measurement, something the measurement lacks, too old, another machine, another config, a notice that runs nothing, a confirmation of what is not chosen",
      want.why === null || (seen.why ?? "").includes(want.why),
      true,
    ) ??
    differs(
      "run",
      "F2 a measurement too old, or taken on another machine or with another config, is refused, and a refusal makes no run",
      seen.refused,
      want.refused,
    ) ??
    differs(
      "run",
      "F1 the run is exactly what the selection stands for, and remembers the measurement",
      { actions: seen.steps.map((one) => one.action).toSorted(), from: seen.from },
      { actions: want.steps.map((one) => one.action).toSorted(), from: want.from },
    ) ??
    differs(
      "run",
      "F3 every step of a run from a measurement waits for the owner, decided at once only when the choice says all it needs; unless held, the decided ones act",
      sorted(seen.steps),
      sorted(want.steps),
    ) ??
    differs(
      "run",
      "F3 only what is decided goes to the Trash, and nothing while the run is held",
      seen.trashed,
      want.trashed,
    ) ??
    differs(
      "run",
      "F1 the command answers with the run it made, as it stands",
      seen.answered,
      seen.stands,
    )
  );
};

const check = (
  plan: Plan,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
): Verdict => {
  for (const { checkpoint, value } of observations) {
    if (checkpoint !== "run") continue;
    const verdict = judge(plan, value as Seen);
    if (verdict !== undefined) return verdict;
  }
  return pass;
};

oracleProperty<Plan, null>({
  id: "from-measure",
  law: {
    statement:
      "For every choice of actions and stops in a measurement, any time later, on this machine or another, with the config changed or not: a measurement that is not there, older than measure_max_age_hours, taken on another machine or with a config that means something else is refused (saying what changed; the same config written with its keys and lists in another order is no other config), a selection of a notice that runs nothing too, and no run is made (F2); otherwise the run's steps are exactly the actions the selection stands for, and it remembers the measurement (F1), each waiting for the owner, decided for the Trash at once only when it needs nothing more (no confirmation it lacks, no agreement to lose a worktree's changes it lacks, not both ways of one item), and, unless the run is held, the decided ones act and go to the Trash (F3)",
    authority:
      "owner decision 2026-12-04 (engine laws F: F2 too old / other config / other machine → refused; was docs/architecture.md, removed 2026-12-05: a run from a measurement is exactly what the owner picked, and every such step waits for --continue); src/workflows/fromMeasure.ts's contract (a step that needs more than the choice waits undecided while the others act); the Disk panel and the CLI share one selection format (src/engine/selection.ts)",
    limits:
      "One driver (devToolData, two folders, a Deeper way, a worktree kind and notices optional); an unheld run's acting is judged only as Done and the Trash's count (the run oracles own verification); the same-config check is by meaning (owner report 2026-12-05: a config rewritten by a migration refused every run)",
  },
  owns: ["src/workflows/fromMeasure.ts", "src/workflows/selected.ts"],
  histories: { arbitrary: historyArb, runs: 40, fixedSeeds: [1], fixed: FIXED },
  model: () => null,
  driver: recording(drive),
  check: (plan, observations) => thrownVerdict(observations) ?? check(plan, observations),
  timeout: 120_000,
});
