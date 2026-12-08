// What is never removed (laws PR1–PR3): on generated paths under the system's
// roots, the home folder, look-alikes of them (/usrx, /Systemx) and names of
// secrets and endpoint-security vendors, protectionReason refuses exactly the
// paths the protection list names, and its reason names one thing that
// protects the path. /private is the pathPattern oracle's (G2, G5).
// What runs is never removed (PR4, PR5): the running cleanup and the app it runs in, on paths in,
// beside and above them (PR4); and through a whole run on a world whose repository holds the
// running install, planned with it running or before (PR5). An installed package: PR6
// (protectionPackaged.oracle.test.ts).
import { array, constantFrom, record } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { Effect } from "effect";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import { AbsolutePath, MeasureSnapshotId } from "../../src/domain/primitives.ts";
import { ALL } from "../../src/domain/records.ts";
import type { RunningPart } from "../../src/domain/running.ts";
import type { Step } from "../../src/domain/step.ts";
import { protectionReason } from "../../src/engine/protection.ts";
import { WITHHELD } from "../../src/engine/withheld.ts";
import { Surveyed } from "../../src/plan/surveyed.ts";
import { applyFromMeasure } from "../../src/workflows/fromMeasure.ts";
import { measure } from "../../src/workflows/measure.ts";
import { makeWorld, START, WORKSPACE } from "../support/world.ts";

const HOME = "/Users/o";

// Where a path starts: each protected root, a folder inside one, the home
// folder, and look-alikes that share a root's first letters.
const ROOTS = [
  "/",
  "/usr",
  "/usr/local",
  "/usrx",
  "/Library",
  "/Library/Caches",
  "/Library/Apple",
  "/Library/Extensions",
  "/Library/Keychains",
  "/Applications",
  "/Users",
  "/Users/Shared",
  HOME,
  "/Users/other",
  "/System",
  "/Systemx",
  "/bin",
  "/sbin",
  "/etc",
  "/opt",
  "/private",
] as const;

// What may follow: plain names, secrets' names in another case or inside a
// longer name, endpoint-security bundle ids and names that only look like one.
const NAMES = [
  "a",
  "Caches",
  "SSH-keys",
  "Gnupg",
  "notes.1Password",
  "com.crowdstrike.falcon",
  "com.sentinelone.agent",
  "com.jamf.protect.daemon",
  "xcom.sentinelone.agent",
  "com.jamf.protectx",
] as const;

interface Plan {
  readonly root: (typeof ROOTS)[number];
  readonly names: ReadonlyArray<(typeof NAMES)[number]>;
}

const historyArb = record({
  root: constantFrom(...ROOTS),
  names: array(constantFrom(...NAMES), { maxLength: 3 }),
});

const segmentsOf = (path: string) => path.split("/").filter((one) => one !== "");

const pathOf = (plan: Plan) => `/${[...segmentsOf(plan.root), ...plan.names].join("/")}`;

const drive = (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const path = pathOf(plan);
  // /private below its root is the allowlist's (pathPattern oracle).
  if (path.startsWith("/private/")) return;
  observe(
    "reason",
    protectionReason(AbsolutePath.make(path), { home: AbsolutePath.make(HOME), running: [] }),
  );
};

// ---- the model ------------------------------------------------------------------------

// The protection list (src/engine/protection.ts, ported from Mole).
const CRITICAL_ITSELF = new Set([
  "/",
  "/usr",
  "/Library",
  "/Applications",
  "/Users",
  "/Users/Shared",
  "/private",
]);
const CRITICAL_TREES = [
  "/System",
  "/bin",
  "/sbin",
  "/etc",
  "/Library/Apple",
  "/Library/Extensions",
  "/Library/Keychains",
];
const SECRETS = [
  "1password",
  "keychain",
  "bitwarden",
  "lastpass",
  "keepass",
  "dashlane",
  "enpass",
  "ssh",
  "gpg",
  "gnupg",
];
const ENDPOINT_SECURITY = ["com.crowdstrike.", "com.sentinelone.", "com.jamf.protect."];

// Whether `path` is `root` or inside it, segment by segment.
const within = (path: string, root: string) => {
  const inner = segmentsOf(path);
  return segmentsOf(root).every((segment, at) => inner[at] === segment);
};

// What the reason may name: one thing for each rule that protects the path.
const protectingWords = (path: string): ReadonlyArray<string> => {
  const segments = segmentsOf(path);
  return [
    ...(path === HOME || CRITICAL_ITSELF.has(path) ? ["critical folder"] : []),
    ...CRITICAL_TREES.filter((root) => within(path, root)).map((root) => `inside ${root}`),
    ...(within(path, "/usr") && path !== "/usr" && !within(path, "/usr/local")
      ? ["inside /usr"]
      : []),
    ...SECRETS.filter((name) => segments.some((one) => one.toLowerCase().includes(name))).map(
      (name) => `holds secrets (${name})`,
    ),
    ...ENDPOINT_SECURITY.filter((prefix) => segments.some((one) => one.startsWith(prefix))).map(
      (prefix) => `endpoint security (${prefix}*)`,
    ),
  ];
};

const check = (
  plan: Plan,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
): Verdict => {
  const observed = observations.find((one) => one.checkpoint === "reason");
  // Nothing observed: a path below /private, the pathPattern oracle's.
  if (observed === undefined) return pass;
  const reason = observed.value;
  const words = protectingWords(pathOf(plan));
  const named = typeof reason === "string" && words.some((word) => reason.includes(word));
  return (
    differs(
      "reason",
      "PR1 the home folder and the critical folders themselves are never removed, what is inside them may be; PR2 nothing at or inside a critical tree, nor inside /usr but /usr/local; PR3 nothing with a secret's name in it, nor an endpoint-security vendor's bundle; the reason names what protects it",
      { refused: reason !== null, named: reason === null || named },
      { refused: words.length > 0, named: true },
    ) ?? pass
  );
};

const plan = (root: Plan["root"], ...names: Plan["names"]): Plan => ({ root, names });

oracleProperty<Plan, null>({
  id: "protection",
  law: {
    statement:
      "For every path, protectionReason refuses the home folder and each critical folder itself (/, /usr, /Library, /Applications, /Users, /Users/Shared, /private) but not what is inside them (PR1); every path at or inside a critical tree (/System, /bin, /sbin, /etc, /Library/Apple, /Library/Extensions, /Library/Keychains) and inside /usr except /usr/local (PR2); every path with a secret's name in a segment (any case) or a segment that starts with an endpoint-security vendor's bundle prefix (PR3); a path that only looks like a root (/usrx) is not protected; the reason names one rule that protects the path",
    authority:
      "src/engine/protection.ts: the port of Mole's critical_roots, sensitive names and ENDPOINT_SECURITY_BUNDLE_PREFIXES (lib/core/file_ops.sh:1044-1129, lib/core/app_protection_data.sh:215-226) and its comments (critical trees: never removed, nor anything below them; critical folders: never removed themselves, what is inside may be; the home folder: itself never removable; endpoint security: touching their caches trips tamper protection)",
    limits:
      "Paths of up to three names under twenty-one roots, one home folder; /private below its root is the pathPattern oracle's (G2, G5); which of several protecting rules the reason names is free; the lists themselves are the port's data, and paths are taken as given (resolving symlinks is the callers')",
  },
  owns: ["src/engine/protection.ts#protectionReason"],
  histories: {
    arbitrary: historyArb,
    runs: 400,
    fixedSeeds: [1, 2],
    fixed: [
      { name: "the root itself", history: plan("/") },
      { name: "the home folder itself", history: plan(HOME) },
      { name: "inside the home folder", history: plan(HOME, "a") },
      { name: "/usr itself", history: plan("/usr") },
      { name: "inside /usr", history: plan("/usr", "a") },
      { name: "inside /usr/local", history: plan("/usr/local", "a") },
      { name: "a look-alike of /usr", history: plan("/usrx", "a") },
      { name: "inside a critical tree", history: plan("/System", "a") },
      {
        name: "an endpoint-security cache",
        history: plan("/Library/Caches", "com.jamf.protect.daemon"),
      },
      {
        name: "only like an endpoint-security bundle",
        history: plan(HOME, "xcom.sentinelone.agent"),
      },
      { name: "a secret's name in another case", history: plan(HOME, "SSH-keys") },
    ],
  },
  model: () => null,
  driver: recording(drive),
  check: (history, observations) => thrownVerdict(observations) ?? check(history, observations),
});

// ---- PR4: what runs, path by path ------------------------------------------------------

// What runs, as the Place derives it: the checkout (src/main.ts's package), the Node it runs on,
// the app the plugin runs in.
const PARTS: ReadonlyArray<RunningPart> = [
  { path: AbsolutePath.make(`${HOME}/Workspace/mac-cleanup`), of: "cleanup" },
  { path: AbsolutePath.make(`${HOME}/.nvm/versions/node/v24.12.0/bin/node`), of: "cleanup" },
  { path: AbsolutePath.make("/Applications/OpenCode.app"), of: "host" },
];

interface Near {
  readonly part: number;
  // Segments taken off the part (an ancestor), then names put after it.
  readonly up: number;
  readonly names: ReadonlyArray<"plugin" | "dist" | "node_modules" | "x">;
  // The last segment with a letter added: a sibling that only looks like it.
  readonly lookalike: boolean;
}

const nearArb = record({
  part: constantFrom(0, 1, 2),
  up: constantFrom(0, 0, 1, 2, 3),
  names: array(
    constantFrom("plugin" as const, "dist" as const, "node_modules" as const, "x" as const),
    {
      maxLength: 2,
    },
  ),
  lookalike: constantFrom(false, false, true),
});

const partOf = (near: Near) => PARTS[near.part] ?? PARTS[0]!;

const nearPath = (near: Near) => {
  const base = segmentsOf(partOf(near).path);
  const kept = base.slice(0, Math.max(1, base.length - near.up));
  const last = kept.length - 1;
  const named = near.lookalike ? kept.map((one, at) => (at === last ? `${one}x` : one)) : kept;
  return `/${[...named, ...near.names].join("/")}`;
};

const RUNNING_WORDS = { cleanup: "the running cleanup", host: "the running OpenCode" } as const;

oracleProperty<Near, null>({
  id: "protection-running",
  law: {
    statement:
      "For every path in, beside or above a part of what runs (the cleanup's checkout, the Node it runs on, the app it runs in), protectionReason refuses exactly the paths at or inside a part and the folders holding one (PR4); a sibling that only shares a prefix (mac-cleanupx) is not refused for it; the reason names the running cleanup or the running OpenCode, or another rule that protects the path",
    authority:
      'Incident 2026-12-05: the owner\'s run 1 step 9 trashed …/mac-cleanup/plugin/dist as a build artifact, the installed plugin OpenCode loads; owner decision 2026-12-05 "never break itself": nothing under the running install root or the host is ever planned or acted on for removal, whatever config.json says',
    limits:
      "Three parts, up to three segments up and two names down; the parts are given as the Place derives them (real paths); which of several protecting rules the reason names is free",
  },
  owns: ["src/engine/protection.ts#protectionReason"],
  histories: {
    arbitrary: nearArb,
    runs: 300,
    fixedSeeds: [1, 2],
    fixed: [
      {
        name: "the installed plugin's build",
        history: { part: 0, up: 0, names: ["plugin", "dist"], lookalike: false },
      },
      {
        name: "the checkout's dependencies",
        history: { part: 0, up: 0, names: ["node_modules"], lookalike: false },
      },
      {
        name: "the folder holding the checkout",
        history: { part: 0, up: 1, names: [], lookalike: false },
      },
      { name: "a checkout beside it", history: { part: 0, up: 0, names: ["x"], lookalike: true } },
      {
        name: "the Node's version folder",
        history: { part: 1, up: 2, names: [], lookalike: false },
      },
      { name: "another Node version", history: { part: 1, up: 2, names: [], lookalike: true } },
      { name: "inside the host app", history: { part: 2, up: 0, names: ["x"], lookalike: false } },
    ],
  },
  model: () => null,
  driver: recording((near: Near, observe) => {
    const path = AbsolutePath.make(nearPath(near));
    observe("reason", protectionReason(path, { home: AbsolutePath.make(HOME), running: PARTS }));
  }),
  check: (near, observations) => {
    const thrown = thrownVerdict(observations);
    if (thrown !== null) return thrown;
    const reason = observations.find((one) => one.checkpoint === "reason")?.value;
    const path = nearPath(near);
    const hit = PARTS.filter((part) => within(path, part.path) || within(part.path, path));
    const words = [...protectingWords(path), ...hit.map((part) => RUNNING_WORDS[part.of])];
    const named = typeof reason === "string" && words.some((word) => reason.includes(word));
    return (
      differs(
        "reason",
        "PR4 what runs (the cleanup's checkout and what is in it, the Node it runs on, the app it runs in) and every folder holding it is never removed; a look-alike beside it is not protected for it; the reason names what protects it",
        { refused: reason !== null, named: reason === null || named },
        { refused: words.length > 0, named: true },
      ) ?? pass
    );
  },
});

// ---- PR5: a whole run over a repository holding the running install --------------------

interface Install {
  // The install is the repository itself, or a folder in it.
  readonly placement: "root" | "nested";
  readonly idleDays: 5 | 40 | 120 | 400;
  // What config.json says of the repository: nothing, a delete rule by path or by name.
  readonly rule: "none" | "deletePath" | "deleteName";
  // The measurement the run starts from was taken with the install running there, or before (an
  // older version took it, as run 1's was); the run acts with it running.
  readonly planned: "running" | "before";
}

const installArb = record({
  placement: constantFrom("root" as const, "nested" as const),
  idleDays: constantFrom(5 as const, 40 as const, 120 as const, 400 as const),
  rule: constantFrom("none" as const, "deletePath" as const, "deleteName" as const),
  planned: constantFrom("running" as const, "before" as const),
});

const REPO = `${WORKSPACE}/mac-cleanup`;
const OTHER = `${WORKSPACE}/other`;
const installOf = (given: Install) => (given.placement === "root" ? REPO : `${REPO}/tools/oclean`);

const RULES: Record<Install["rule"], object> = {
  none: {},
  deletePath: { delete: { paths: ["~/Workspace/mac-cleanup"], names: [] } },
  deleteName: { delete: { paths: [], names: ["mac-cleanup"] } },
};

const touches = (targets: ReadonlyArray<string>, install: string) =>
  targets.some((path) => within(path, install) || within(install, path));

const targetsOf = (step: Step) =>
  (step.spec as { readonly targets: ReadonlyArray<string> }).targets;

// As the panel does it (run 1 did): a measurement, every action it offers selected, a run of
// them started from it.
const driveInstall = async (
  given: Install,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const env = await makeWorld();
  try {
    const install = installOf(given);
    const artifacts = [`${install}/plugin/dist`, `${install}/node_modules`];
    env.world.add(REPO, given.idleDays, START, {
      artifacts: [...artifacts, ...(given.placement === "nested" ? [`${REPO}/site/dist`] : [])],
    });
    env.world.add(OTHER, given.idleDays, START, { artifacts: [`${OTHER}/dist`] });
    if (given.rule !== "none") await env.setConfig({ repos: RULES[given.rule] });
    const running: Array<RunningPart> = [{ path: AbsolutePath.make(install), of: "cleanup" }];
    if (given.planned === "running") env.world.runningParts = running;
    const view = await env.run(measure);
    const found = await env.run(
      Effect.flatMap(Effect.service(Surveyed), (surveyed) => surveyed.survey(ALL)),
    );
    const offered = found.proposals.filter((one) => one.effect._tag !== "ReportOnly");
    env.world.runningParts = running;
    const run = await env.run(
      applyFromMeasure({
        snapshot: MeasureSnapshotId.make(view.snapshot),
        select: offered.map((one) => one.id),
        confirmDestructive: "All",
        discardChanges: false,
        hold: false,
      }),
    );
    const left = env.world.repos.get(REPO)?.artifacts ?? [];
    observe("run", {
      offered: offered.filter((one) => touches(one.targets, install)).map((one) => one.id),
      withheld: found.proposals
        .filter((one) => one.kind === WITHHELD.repos && one.targets[0] === REPO)
        .map((one) => (one.facts as { readonly reason: string }).reason),
      acted: run.steps
        .filter((step) => touches(targetsOf(step), install))
        .map((step) => ({
          subject: step.subject,
          state: step.state._tag,
          reason: "reason" in step.state ? step.state.reason : null,
        })),
      kept: artifacts.filter((path) => left.includes(path)),
      trashed: env.world.trash.filter((path) => touches([path], install)),
      gcs: env.world.gcs.filter((path) => touches([path], install)),
      otherOffered: offered.some((one) => one.targets.includes(AbsolutePath.make(`${OTHER}/dist`))),
      otherCleaned: !(env.world.repos.get(OTHER)?.artifacts ?? []).includes(`${OTHER}/dist`),
    });
  } finally {
    await env.dispose();
  }
};

interface RunSeen {
  readonly offered: ReadonlyArray<string>;
  readonly withheld: ReadonlyArray<string>;
  readonly acted: ReadonlyArray<{ subject: string; state: string; reason: string | null }>;
  readonly kept: ReadonlyArray<string>;
  readonly trashed: ReadonlyArray<string>;
  readonly gcs: ReadonlyArray<string>;
  readonly otherOffered: boolean;
  readonly otherCleaned: boolean;
}

const checkInstall = (given: Install, seen: RunSeen): Verdict => {
  const install = installOf(given);
  const artifacts = [`${install}/plugin/dist`, `${install}/node_modules`];
  const stopped = seen.acted.map((one) => ({
    subject: one.subject,
    done: one.state === "Done",
    named: one.reason?.includes("the running cleanup") ?? false,
  }));
  return (
    differs(
      "run",
      "PR5 nothing in, or holding, the running install is ever removed, whatever config.json says: every artifact in it stays, it is never trashed nor gc'd",
      { kept: seen.kept, trashed: seen.trashed, gcs: seen.gcs },
      { kept: artifacts, trashed: [], gcs: [] },
    ) ??
    differs(
      "run",
      "PR5 a step planned before the install ran there is stopped right before it acts, saying it is part of the running cleanup",
      stopped,
      stopped.map((one) => ({ subject: one.subject, done: false, named: true })),
    ) ??
    (given.planned === "running"
      ? differs(
          "run",
          "PR5 measured with the install running: no action touches it, and the repository's removal is withheld saying it is part of the running cleanup",
          {
            offered: seen.offered,
            withheld: seen.withheld.some((why) => why.includes("the running cleanup")),
          },
          { offered: [], withheld: true },
        )
      : null) ??
    differs(
      "run",
      "PR5 the rest of the run goes on: another repository's build output, chosen, goes",
      seen.otherCleaned,
      seen.otherOffered,
    ) ??
    pass
  );
};

oracleProperty<Install, null>({
  id: "protection-running-install",
  law: {
    statement:
      "On a world whose repository holds the running install (the repository itself or a folder in it), idle any time, with or without a delete rule naming it by path or name, a measurement taken with the install running offers no action touching it and shows the repository's removal withheld saying it is part of the running cleanup; a measurement taken before it ran there (as run 1's was) has everything it offers selected and run, and every step touching the install is stopped right before it acts with that reason; nothing in or holding it is trashed, its artifacts (plugin/dist, node_modules) stay, it is not gc'd; another repository's build output still goes once due (PR5)",
    authority:
      'Incident 2026-12-05: run 1 step 9 trashed …/mac-cleanup/plugin/dist (the installed plugin) as a repos build artifact; owner decision 2026-12-05 "never break itself" (src/engine/protection.ts PR4, src/run/step.ts verify, src/engine/drivers/repos/idle.ts)',
    limits:
      "The repos and archives drivers on the world in memory; one install part (its checkout); what runs is given as the Place gives it; the owner selects every action the measurement offers, destructive ones confirmed",
  },
  owns: [
    "src/engine/protection.ts#protectionReason",
    "src/run/step.ts#verify",
    "src/engine/drivers/repos/idle.ts#repoProposals",
  ],
  histories: {
    arbitrary: installArb,
    runs: 24,
    fixedSeeds: [1],
    fixed: [
      {
        name: "run 1: the checkout idle, measured by an older version, run with it installed",
        history: { placement: "root", idleDays: 40, rule: "none", planned: "before" },
      },
      {
        name: "a delete rule naming the checkout",
        history: { placement: "root", idleDays: 400, rule: "deletePath", planned: "running" },
      },
      {
        name: "the install in a folder of a repository, by name",
        history: { placement: "nested", idleDays: 120, rule: "deleteName", planned: "before" },
      },
    ],
  },
  model: () => null,
  driver: recording(driveInstall),
  check: (history, observations) => {
    const thrown = thrownVerdict(observations);
    if (thrown !== null) return thrown;
    const seen = observations.find((one) => one.checkpoint === "run")?.value as RunSeen | undefined;
    if (seen === undefined)
      return differs("run", "PR5 the run is observed", "nothing", "a run") ?? pass;
    return checkInstall(history, seen);
  },
});
