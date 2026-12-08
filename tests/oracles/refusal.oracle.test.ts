// What the engine refuses (law R1): on generated claims and proposals, a
// proposal is refused when its effect reaches beyond its targets, touches
// what its owner does not own, sits in another driver's cloud folder or on
// another disk, is protected, or would remove a folder holding someone
// else's claim.
import { array, boolean, constantFrom, option, record } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import { AbsolutePath } from "../../src/domain/primitives.ts";
import type { ActionProposal } from "../../src/engine/action.ts";
import type { Claim } from "../../src/engine/claim.ts";
import { ActionId, ActionKind, DriverId, OwnerKey } from "../../src/engine/ids.ts";
import { resolveOwnership } from "../../src/engine/ownership.ts";
import { refusal } from "../../src/engine/refusal.ts";
import { localPlaces } from "../../src/system/Places.ts";

const HOME = AbsolutePath.make("/h");
const PATHS = [
  "/h",
  "/h/a",
  "/h/a/b",
  "/h/a/b/c",
  "/h/a/.ssh",
  "/h/e",
  "/h/e/f",
  "/System/x",
] as const;
const DRIVERS = ["cloud", "appFootprint", "devToolData"] as const;

// ---- R1: the engine's refusal ---------------------------------------------------------

const refusalArb = record({
  claims: array(
    record({
      path: constantFrom(...PATHS),
      driver: constantFrom(...DRIVERS),
      // The proposal's owner is "k"; "n" is another owner of a driver (a nested repository).
      key: constantFrom("k", "k", "n"),
      boundary: constantFrom<"Exclude" | "Sealed" | null>(null, null, "Exclude", "Sealed"),
    }),
    { maxLength: 5 },
  ),
  owner: constantFrom(...DRIVERS),
  targets: array(constantFrom(...PATHS), { minLength: 1, maxLength: 2 }),
  effect: constantFrom("Trash", "ToolCommand", "ReportOnly"),
  // The effect's own paths: the targets (or the first alone), or one more.
  extra: option(constantFrom(...PATHS), { nil: null }),
  firstOnly: boolean(),
});

interface RefusalHistory {
  readonly claims: ReadonlyArray<{
    path: string;
    driver: string;
    key: string;
    boundary: "Exclude" | "Sealed" | null;
  }>;
  readonly owner: string;
  readonly targets: ReadonlyArray<string>;
  readonly effect: "Trash" | "ToolCommand" | "ReportOnly";
  readonly extra: string | null;
  // The effect names the first target alone: the others are taken along, not trashed by name.
  readonly firstOnly: boolean;
}

const ownerRef = (driver: string, key = "k") => ({
  driver: DriverId.make(driver),
  key: OwnerKey.make(key),
  label: driver,
});

// One claim per path (the first): ties are the ownership oracle's.
const claimsOf = (plan: RefusalHistory): ReadonlyArray<Claim> =>
  plan.claims
    .filter((one, at) => plan.claims.findIndex((other) => other.path === one.path) === at)
    .map((one) => ({
      path: AbsolutePath.make(one.path),
      owner: ownerRef(one.driver, one.key),
      strength: "Exact",
      evidence: [{ _tag: "Fallback" }],
      facet: null,
      boundary: one.boundary,
    }));

const touchedOf = (plan: RefusalHistory) => [
  ...(plan.firstOnly ? plan.targets.slice(0, 1) : plan.targets),
  ...(plan.extra === null ? [] : [plan.extra]),
];

const proposalOf = (plan: RefusalHistory): ActionProposal => {
  const targets = plan.targets.map((one) => AbsolutePath.make(one)) as [
    AbsolutePath,
    ...Array<AbsolutePath>,
  ];
  const paths = touchedOf(plan).map((one) => AbsolutePath.make(one)) as [
    AbsolutePath,
    ...Array<AbsolutePath>,
  ];
  const effect =
    plan.effect === "Trash"
      ? { _tag: "Trash" as const, paths }
      : plan.effect === "ToolCommand"
        ? { _tag: "ToolCommand" as const, argv: ["tool"] as [string], cwd: null }
        : { _tag: "ReportOnly" as const };
  return {
    id: ActionId.make("a"),
    owner: ownerRef(plan.owner),
    kind: ActionKind.make("Clear"),
    targets,
    effect,
    risk: "Low",
    regenerates: "Rebuilt",
    frees: { _tag: "Unknown" },
    facts: {},
    guards: [],
    consent: "Required",
    why: "w",
  } as unknown as ActionProposal;
};

const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

const deepest = (claims: RefusalHistory["claims"], path: string) =>
  claims
    .filter((one, at) => claims.findIndex((other) => other.path === one.path) === at)
    .filter((one) => under(path, one.path))
    .toSorted((a, b) => b.path.length - a.path.length);

// The model: the first claim of each path, outer ones first; none inside an
// Exclude or another driver's Sealed claim (the ownership rules).
const accepted = (plan: RefusalHistory) => {
  const kept: Array<RefusalHistory["claims"][number]> = [];
  const firsts = plan.claims.filter(
    (one, at) => plan.claims.findIndex((other) => other.path === one.path) === at,
  );
  for (const one of firsts.toSorted((a, b) => a.path.length - b.path.length)) {
    const blocked = kept.some(
      (outer) =>
        outer.path !== one.path &&
        under(one.path, outer.path) &&
        (outer.boundary === "Exclude" ||
          (outer.boundary === "Sealed" && outer.driver !== one.driver)),
    );
    if (!blocked) kept.push(one);
  }
  return kept;
};

const PROTECTED = (path: string) =>
  path === "/h" || path.includes(".ssh") || under(path, "/System");

// What a refusal must say, any one of these ways (each a list of words it
// names); null: no refusal.
type Says = ReadonlyArray<ReadonlyArray<string>> | null;

// Why one path it touches may not be touched; null when it may.
const pathRefusal = (plan: RefusalHistory, owner: Owner, path: string): Says => {
  if (owner?.boundary === "Sealed" && owner.driver !== plan.owner) {
    return [[path, "cloud folder", owner.driver]];
  }
  if (owner === null || owner.driver !== plan.owner || owner.key !== "k") {
    return [[path, "not owned by", plan.owner]];
  }
  if (owner.boundary === "Exclude") return [[path, "not on this disk"]];
  return PROTECTED(path) ? [[path]] : null;
};

type Owner = RefusalHistory["claims"][number] | null;

const refused = (plan: RefusalHistory): Says => {
  const kept = accepted(plan);
  const ownerAt = (path: string): Owner => deepest(kept, path)[0] ?? null;
  if (plan.effect === "ReportOnly") {
    const stranger = plan.targets.find(
      (path) => ownerAt(path)?.driver !== plan.owner || ownerAt(path)?.key !== "k",
    );
    return stranger === undefined ? null : [[stranger, "not owned by", plan.owner]];
  }
  const touched = plan.effect === "Trash" ? touchedOf(plan) : plan.targets;
  if (!touched.every((path) => plan.targets.some((target) => under(path, target)))) {
    return [["reaches beyond the targets"]];
  }
  for (const path of touched) {
    const why = pathRefusal(plan, ownerAt(path), path);
    if (why !== null) return why;
  }
  if (plan.effect !== "Trash") return null;
  // An owner of its driver whose folder it names among its targets, beyond what it trashes, goes
  // with it (N1: a repository with the repositories inside it).
  const along = new Set(
    plan.targets.flatMap((target) => {
      const at = ownerAt(target);
      return !touched.includes(target) && at?.path === target && at.driver === plan.owner
        ? [at.key]
        : [];
    }),
  );
  const held = kept.filter(
    (claim) =>
      !(claim.driver === plan.owner && (claim.key === "k" || along.has(claim.key))) &&
      touched.some((path) => claim.path !== path && under(claim.path, path)),
  );
  return held.length === 0 ? null : held.map((claim) => ["it holds", claim.path, claim.driver]);
};

// Whether the reason says what one of the ways asks.
const saysOneOf = (reason: unknown, says: NonNullable<Says>) =>
  typeof reason === "string" && says.some((words) => words.every((word) => reason.includes(word)));

oracleProperty<RefusalHistory, null>({
  id: "refusal",
  law: {
    statement:
      "For every proposal and claims, the engine refuses it exactly when its effect reaches beyond its targets, a path it touches is not its owner's (another driver's cloud folder included), is on another disk, is protected (the home folder, secrets, critical roots), or a folder it trashes holds another owner's claim, unless that owner is of its driver and the proposal names its folder among its targets beyond what it trashes (taken along: a repository with the repositories inside it); a report-only proposal only when it names what is not its owner's; the refusal, reported, says which and names the path and the other owner (R1)",
    authority:
      "src/engine/refusal.ts (engine refusal: owner's own targets? cloud? protected? → refused → reported); owner decision 2026-12-04 (engine laws R); owner report 2026-12-05 (onewill holds brand-hub: removed together, taken along by name)",
    limits:
      "refusal() on an eight-folder tree, one claim per path; the protection list is sampled (home, .ssh, /System), the rest and its words are tests/engine-guards.test.ts's; which of several claims a trashed folder holds is named is free; confinement to a fixture home is src/engine/confinement.ts's",
  },
  owns: ["src/engine/refusal.ts"],
  histories: {
    arbitrary: refusalArb,
    runs: 1500,
    fixedSeeds: [1, 2],
    fixed: [
      {
        name: "a repository trashed with the repository inside it, named among its targets",
        history: {
          claims: [
            { path: "/h/a", driver: "devToolData", key: "k", boundary: null },
            { path: "/h/a/b", driver: "devToolData", key: "n", boundary: null },
          ],
          owner: "devToolData",
          targets: ["/h/a", "/h/a/b"],
          effect: "Trash",
          extra: null,
          firstOnly: true,
        },
      },
      {
        name: "trashing a folder that holds another owner's claim",
        history: {
          claims: [
            { path: "/h/a", driver: "appFootprint", key: "k", boundary: null },
            { path: "/h/a/b", driver: "devToolData", key: "k", boundary: null },
          ],
          owner: "appFootprint",
          targets: ["/h/a"],
          effect: "Trash",
          extra: null,
          firstOnly: false,
        },
      },
      {
        name: "inside another driver's cloud folder",
        history: {
          claims: [
            { path: "/h/e", driver: "cloud", key: "k", boundary: "Sealed" },
            { path: "/h/e/f", driver: "devToolData", key: "k", boundary: null },
          ],
          owner: "devToolData",
          targets: ["/h/e/f"],
          effect: "Trash",
          extra: null,
          firstOnly: false,
        },
      },
    ],
  },
  model: () => null,
  driver: recording((plan: RefusalHistory, observe) => {
    const map = resolveOwnership(
      claimsOf(plan),
      DRIVERS.map((id) => DriverId.make(id)),
    );
    observe(
      "refusal",
      refusal(proposalOf(plan), map, { home: HOME, running: [] }, localPlaces(HOME).mediumOf),
    );
  }),
  check: (plan, observations): Verdict => {
    const thrown = thrownVerdict(observations);
    if (thrown !== null) return thrown;
    const reason = observations[0]?.value;
    const says = refused(plan);
    return (
      differs(
        "refusal",
        "R1 the engine refuses what reaches beyond its owner",
        typeof reason === "string" ? "refused" : reason === null ? "offered" : "neither",
        says === null ? "offered" : "refused",
      ) ??
      (says === null
        ? undefined
        : differs(
            "refusal",
            "R1 a refusal says why: beyond its targets, in another driver's cloud folder (named), not its owner's, not on this disk, protected, or holding another owner's claim (named)",
            saysOneOf(reason, says),
            true,
          )) ??
      pass
    );
  },
});
