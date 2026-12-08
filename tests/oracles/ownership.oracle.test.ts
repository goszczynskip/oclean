// One owner per path (laws O1–O5): on generated claims over a small tree of
// folders (drivers, strengths, boundaries, the owner's decisions on contested
// paths) and sizes (measured, partial, unreadable), every path has the one
// owner the rules give it, an equal tie is the owner's to decide and nobody's
// until then, nothing stands inside another filesystem or another driver's
// sealed folder (an owner that claims a folder both Sealed and not seals it),
// and each byte is counted once, an unreadable size never as 0.
import { array, boolean, constantFrom, nat, option, record } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import { AbsolutePath } from "../../src/domain/primitives.ts";
import type { Claim, Strength } from "../../src/engine/claim.ts";
import { DriverId, OwnerKey } from "../../src/engine/ids.ts";
import { ownerOf, ownerTallies, ownTallies, resolveOwnership } from "../../src/engine/ownership.ts";
import type { Sized } from "../../src/engine/walker.ts";

const PATHS = ["/h", "/h/a", "/h/a/b", "/h/a/b/c", "/h/a/d", "/h/e", "/h/e/f"] as const;
const PROBES = [...PATHS, "/h/a/b/c/x", "/h/e/f/y", "/h/z", "/elsewhere"] as const;
const DRIVERS = ["cloud", "appFootprint", "packageManagers", "devToolData", "residual"] as const;
// A driver the registry does not order: after every driver it orders.
const STRAY = "stray";
const STRENGTHS: ReadonlyArray<Strength> = ["Exact", "Rule", "Heuristic", "Fallback"];

const claimArb = record({
  path: constantFrom(...PATHS),
  driver: constantFrom<string>(...DRIVERS, STRAY),
  key: constantFrom("k1", "k2"),
  strength: constantFrom(...STRENGTHS),
  boundary: constantFrom<"Exclude" | "Sealed" | null>(null, null, null, "Exclude", "Sealed"),
});

const sizeArb = record({
  path: constantFrom(...PATHS),
  kind: constantFrom(
    "measured",
    "measured",
    "partial",
    "unreadable",
    "missing",
    "otherDevice",
    "notSized",
  ),
  bytes: nat(1000),
});

interface Plan {
  readonly claims: ReadonlyArray<{
    path: string;
    driver: string;
    key: string;
    strength: Strength;
    boundary: "Exclude" | "Sealed" | null;
  }>;
  readonly decisions: ReadonlyArray<{ path: string; driver: string | null }>;
  readonly sizes: ReadonlyArray<{ path: string; kind: string; bytes: number }>;
}

const historyArb = record({
  claims: array(claimArb, { maxLength: 8 }),
  decisions: array(
    record({
      path: constantFrom(...PATHS),
      driver: option(constantFrom<string>(...DRIVERS, STRAY), { nil: null }),
    }),
    { maxLength: 3 },
  ),
  sizes: array(sizeArb, { maxLength: 8 }),
  unused: boolean(),
});

const claimOf = (one: Plan["claims"][number]): Claim => ({
  path: AbsolutePath.make(one.path),
  owner: { driver: DriverId.make(one.driver), key: OwnerKey.make(one.key), label: one.key },
  strength: one.strength,
  evidence: [{ _tag: "Fallback" }],
  facet: null,
  boundary: one.boundary,
});

const sameOwner = (a: Plan["claims"][number], b: Plan["claims"][number]) =>
  a.path === b.path && a.driver === b.driver && a.key === b.key;

// The claims as drivers make them: one owner may claim one path more than
// once (two rules), as strong or not, each Sealed or not on its own; when its
// first claim of the path is an Exclude, all of them are.
const claimsOf = (plan: Plan) =>
  plan.claims.map((one) => {
    const first = plan.claims.find((other) => sameOwner(one, other)) ?? one;
    if (first.boundary === "Exclude") return { ...one, boundary: first.boundary };
    return one.boundary === "Exclude" ? { ...one, boundary: first.boundary } : one;
  });

// The boundary an owner's claims of a path give it: Exclude when they are,
// else Sealed when any of them is, whichever came first and however strong
// (O5: when unsure, keep others out), else none.
const boundaryOf = (plan: Plan, claim: Plan["claims"][number]) => {
  const own = claimsOf(plan).filter((other) => sameOwner(claim, other));
  if (own.some((other) => other.boundary === "Exclude")) return "Exclude";
  return own.some((other) => other.boundary === "Sealed") ? "Sealed" : null;
};

// The registry's order of a driver; one it does not order comes last.
const orderOf = (driver: string) => {
  const at = DRIVERS.indexOf(driver as never);
  return at === -1 ? DRIVERS.length : at;
};

const withBoundary = (
  one: Plan["claims"][number],
  boundary: Plan["claims"][number]["boundary"],
) => ({
  ...one,
  boundary,
});

// Each owner's strongest claim on a path, the first given of equally strong
// ones, with the boundary all of its claims of the path give it.
const distinctClaims = (plan: Plan) => {
  const claims = claimsOf(plan);
  return claims
    .filter(
      (one, at) =>
        !claims.some(
          (other, index) =>
            sameOwner(one, other) &&
            (rank(other.strength) < rank(one.strength) ||
              (rank(other.strength) === rank(one.strength) && index < at)),
        ),
    )
    .map((one) => withBoundary(one, boundaryOf(plan, one)));
};

const decisionsOf = (plan: Plan) =>
  new Map(
    plan.decisions.flatMap((one) =>
      one.driver === null
        ? []
        : [[AbsolutePath.make(one.path), DriverId.make(one.driver)] as const],
    ),
  );

const SIZED: Record<string, (bytes: number) => Sized> = {
  unreadable: () => ({ _tag: "Unreadable", reason: "denied" }),
  missing: () => ({ _tag: "Missing" }),
  otherDevice: () => ({ _tag: "OtherDevice" }),
  notSized: () => ({ _tag: "NotSized" }),
  partial: (bytes) => ({ _tag: "Measured", bytes: bytes as never, complete: false }),
};

const sizedOf = (one: Plan["sizes"][number]): Sized =>
  SIZED[one.kind]?.(one.bytes) ?? { _tag: "Measured", bytes: one.bytes as never, complete: true };

const sizesOf = (plan: Plan) =>
  new Map(plan.sizes.map((one) => [AbsolutePath.make(one.path), sizedOf(one)] as const));

const drive = (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const map = resolveOwnership(
    claimsOf(plan).map((one) => claimOf(one)),
    DRIVERS.map((id) => DriverId.make(id)),
    decisionsOf(plan),
  );
  observe(
    "owners",
    PROBES.map((path) => [path, ownerOf(map, AbsolutePath.make(path))?.owner ?? null]),
  );
  observe(
    "conflicts",
    map.conflicts
      .map((one) => [
        one.path,
        one.decided,
        one.candidates.map((claim) => `${claim.owner.driver}/${claim.owner.key}`),
      ])
      .toSorted((a, b) => String(a).localeCompare(String(b))),
  );
  const own = ownTallies(map, sizesOf(plan));
  observe(
    "owners' bytes",
    [...ownerTallies(map, own)]
      .map(([key, tally]) => [key, tally.bytes, tally.complete, tally.unreadable.toSorted(byText)])
      .toSorted(byText),
  );
  observe(
    "tallies",
    [...own]
      .map(([path, tally]) => [path, tally.bytes, tally.complete, tally.unreadable])
      .toSorted(byText),
  );
};

// ---- the model ------------------------------------------------------------------------

const byText = (a: unknown, b: unknown) => String(a).localeCompare(String(b));

const rank = (strength: Strength) => STRENGTHS.indexOf(strength);
const parentOf = (path: string) =>
  path === "/" ? null : path.slice(0, path.lastIndexOf("/")) || "/";
const above = (path: string): ReadonlyArray<string> => {
  const found: Array<string> = [];
  for (let at = parentOf(path); at !== null; at = parentOf(at)) found.push(at);
  return found;
};

interface Settled {
  readonly owners: ReadonlyMap<string, Plan["claims"][number]>;
  readonly conflicts: ReadonlyArray<readonly [string, string | null, ReadonlyArray<string>]>;
}

// Per path the strongest; an equal tie of owners goes to the decided driver,
// else to nobody; outer claims first, none inside an Exclude, none inside
// another driver's Sealed folder.
const settle = (plan: Plan): Settled => {
  const decisions = new Map(
    plan.decisions.filter((one) => one.driver !== null).map((one) => [one.path, one.driver]),
  );
  const conflicts: Array<readonly [string, string | null, ReadonlyArray<string>]> = [];
  const kept: Array<Plan["claims"][number]> = [];
  for (const path of PATHS) {
    const here = distinctClaims(plan).filter((one) => one.path === path);
    const best = Math.min(...here.map((one) => rank(one.strength)));
    // Equally strong ones in the registry's order, then as given.
    const top = here
      .filter((one) => rank(one.strength) === best)
      .toSorted((a, b) => orderOf(a.driver) - orderOf(b.driver));
    if (top.length === 0) continue;
    if (top.length === 1) {
      kept.push(top[0] as Plan["claims"][number]);
      continue;
    }
    const chosen = top.find((one) => one.driver === decisions.get(path)) ?? null;
    conflicts.push([path, chosen?.driver ?? null, top.map((one) => `${one.driver}/${one.key}`)]);
    if (chosen !== null) kept.push(chosen);
  }
  const owners = new Map<string, Plan["claims"][number]>();
  for (const one of kept.toSorted((a, b) => a.path.length - b.path.length)) {
    const blocked = above(one.path).some((at) => {
      const outer = owners.get(at);
      return (
        outer !== undefined &&
        (outer.boundary === "Exclude" ||
          (outer.boundary === "Sealed" && outer.driver !== one.driver))
      );
    });
    if (!blocked) owners.set(one.path, one);
  }
  return { owners, conflicts: conflicts.toSorted(byText) };
};

const ownerAt = (settled: Settled, path: string) => {
  const at = [path, ...above(path)].find((one) => settled.owners.has(one));
  const claim = at === undefined ? undefined : settled.owners.get(at);
  return claim === undefined ? null : { driver: claim.driver, key: claim.key, label: claim.key };
};

// Each claim's own bytes: its size less its nearest claimed children's (an
// Exclude claim holds none); what could not be read is listed, never 0 known.
const talliesOf = (plan: Plan, settled: Settled) => {
  const sizes = new Map(plan.sizes.map((one) => [one.path, one]));
  const sizeOf = (path: string) => {
    const one = sizes.get(path);
    const none: Array<string> = [];
    if (one === undefined || one.kind === "unreadable")
      return { bytes: 0, complete: false, unreadable: [path] };
    // Another filesystem, or gone: nothing of this disk's; not sized: unknown.
    if (one.kind === "missing" || one.kind === "otherDevice")
      return { bytes: 0, complete: true, unreadable: none };
    if (one.kind === "notSized") return { bytes: 0, complete: false, unreadable: none };
    return { bytes: one.bytes, complete: one.kind === "measured", unreadable: none };
  };
  const nearest = (path: string) => above(path).find((one) => settled.owners.has(one)) ?? null;
  return [...settled.owners.values()]
    .map((claim) => {
      const whole =
        claim.boundary === "Exclude"
          ? { bytes: 0, complete: true, unreadable: [] }
          : sizeOf(claim.path);
      const held = [...settled.owners.values()]
        .filter((child) => nearest(child.path) === claim.path && child.boundary !== "Exclude")
        .reduce((total, child) => total + sizeOf(child.path).bytes, 0);
      return [
        claim.path,
        Math.max(0, whole.bytes - held),
        whole.complete,
        whole.unreadable,
      ] as const;
    })
    .toSorted(byText);
};

// Each owner's bytes: its claims' own, added.
const ownersBytes = (plan: Plan, settled: Settled) => {
  const totals = new Map<string, { bytes: number; complete: boolean; unreadable: Array<string> }>();
  for (const [path, bytes, complete, unreadable] of talliesOf(plan, settled)) {
    const claim = settled.owners.get(path);
    const key = `${claim?.driver}/${claim?.key}`;
    const before = totals.get(key) ?? { bytes: 0, complete: true, unreadable: [] };
    totals.set(key, {
      bytes: before.bytes + bytes,
      complete: before.complete && complete,
      unreadable: [...before.unreadable, ...unreadable],
    });
  }
  return [...totals]
    .map(([key, one]) => [key, one.bytes, one.complete, one.unreadable.toSorted(byText)])
    .toSorted(byText);
};

const check = (
  plan: Plan,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
): Verdict => {
  const settled = settle(plan);
  for (const { checkpoint, value } of observations) {
    if (checkpoint === "owners' bytes") {
      const verdict = differs(
        checkpoint,
        "O4 each owner's bytes are its claims' own, added, unknown where any is",
        value,
        ownersBytes(plan, settled),
      );
      if (verdict !== undefined) return verdict;
      continue;
    }
    const verdict =
      checkpoint === "owners"
        ? differs(
            "owners",
            "O1/O2/O5 every path has one owner: the deepest claim, the strongest on its path, none inside another driver's folder its owner sealed by any of its claims",
            value,
            PROBES.map((path) => [path, ownerAt(settled, path)]),
          )
        : checkpoint === "conflicts"
          ? differs(
              "conflicts",
              "O3 an equal tie of owners is the owner's to decide: nobody's until config.json ownership names a driver; the conflict names each owner once, in the registry's order",
              value,
              settled.conflicts,
            )
          : differs(
              "tallies",
              "O4 each byte is counted once, and an unreadable size is never a 0 that is known",
              value,
              talliesOf(plan, settled),
            );
    if (verdict !== undefined) return verdict;
  }
  return pass;
};

oracleProperty<Plan & { unused: boolean }, null>({
  id: "ownership",
  law: {
    statement:
      "For every set of claims (one owner claiming a path more than once, a driver the registry does not order), decisions and sizes, every path is owned by the deepest accepted claim at or above it, the strongest on its own path (O1, O2); equally strong claims of different owners are a conflict naming each owner once in the registry's order, and the path is nobody's until the owner's decision names one of their drivers (O3); no claim stands inside an Exclude claim or another driver's Sealed one, and an owner that claims a path both Sealed and not seals it, whichever claim comes first and however strong (O5); each claim's own bytes are its size less its nearest claimed children's, and an unreadable size is listed and incomplete, never a known 0 (O4)",
    authority:
      "owner decision 2026-12-05 (one owner claiming a path both Sealed and unsealed: Sealed wins regardless of claim order; when unsure, keep); owner decision 2026-12-04 (engine laws O; was docs/architecture.md, removed 2026-12-05: two cleaners of one folder would count its bytes twice and could act on it twice, and a folder read as 0 would show free space that is not there); AGENTS.md agent rules (a path two drivers claim equally is the owner's to decide)",
    limits:
      "resolveOwnership, ownerOf and ownTallies on a seven-folder tree; the walker's sizing and the residual's discovery are not driven; one owner's claims of one path are all Exclude or none (each Sealed or not on its own); which of an owner's equally strong claims of one path stands is free (they say the same)",
  },
  owns: ["src/engine/ownership.ts"],
  histories: {
    arbitrary: historyArb,
    runs: 600,
    fixedSeeds: [1, 2],
    fixed: [
      {
        // Found by the random campaign (ORACLE_SEED=-1171434503, shrunk): the
        // owner gave a tied folder to devToolData, which claims it twice, the
        // later claim Sealed. Since 2026-12-05 that seals it (O5), so cloud's
        // deeper Exact claim stands inside another driver's Sealed folder and
        // is refused: the folder is devToolData's whole.
        name: "a decided tie sealed by the winner's later claim keeps the loser out",
        history: {
          claims: [
            { path: "/h/e", driver: "cloud", key: "k1", strength: "Heuristic", boundary: null },
            {
              path: "/h/e",
              driver: "devToolData",
              key: "k1",
              strength: "Heuristic",
              boundary: null,
            },
            {
              path: "/h/e",
              driver: "devToolData",
              key: "k1",
              strength: "Heuristic",
              boundary: "Sealed",
            },
            { path: "/h/e/f", driver: "cloud", key: "k1", strength: "Exact", boundary: null },
          ],
          decisions: [{ path: "/h/e", driver: "devToolData" }],
          sizes: [],
          unused: false,
        },
      },
      {
        // O5 either way round: Sealed first, then unsealed and stronger.
        name: "an owner's Sealed claim seals its folder though an unsealed one came after",
        history: {
          claims: [
            { path: "/h/a", driver: "cloud", key: "k1", strength: "Heuristic", boundary: "Sealed" },
            { path: "/h/a", driver: "cloud", key: "k1", strength: "Exact", boundary: null },
            {
              path: "/h/a/b",
              driver: "devToolData",
              key: "k1",
              strength: "Exact",
              boundary: null,
            },
          ],
          decisions: [],
          sizes: [],
          unused: false,
        },
      },
      {
        name: "an owner's Sealed claim seals its folder though an unsealed one came first",
        history: {
          claims: [
            { path: "/h/a", driver: "cloud", key: "k1", strength: "Exact", boundary: null },
            { path: "/h/a", driver: "cloud", key: "k1", strength: "Exact", boundary: "Sealed" },
            {
              path: "/h/a/b",
              driver: "devToolData",
              key: "k1",
              strength: "Exact",
              boundary: null,
            },
          ],
          decisions: [],
          sizes: [],
          unused: false,
        },
      },
    ],
  },
  model: () => null,
  driver: recording(drive),
  check: (plan, observations) => thrownVerdict(observations) ?? check(plan, observations),
});
