// Generated measured owners for the selection oracles: each a plain spec (its
// graph and what its driver offered, with the real kinds of its driver), as a
// measurement keeps it. The oracles read the spec for their models and hand
// the stored shape to production (`storedOf`, `chooseablesOf`).
import {
  type Arbitrary,
  array,
  boolean,
  constant,
  constantFrom,
  nat,
  oneof,
  option,
  record,
} from "fast-check";
import { withheldArb, withheldOf } from "./withheld.ts";

export interface SpecNode {
  readonly id: string;
  readonly parent: string | null;
  readonly facts: { readonly _tag: string } & Record<string, unknown>;
}

export interface SpecAction {
  readonly id: string;
  readonly kind: string;
  readonly node: string | null;
  readonly whole: boolean;
  readonly frees: number | null;
  readonly due: boolean;
  readonly preselect: boolean;
  // What it removes is lost for good (Destructive).
  readonly lost: boolean;
  // The Default action it is the Deeper alternative of.
  readonly alternativeOf: string | null;
  readonly reportOnly: boolean;
  // A report-only action's words: why its driver withholds what it stands
  // for (engine/withheld.ts); null for any other.
  readonly reason: string | null;
}

export interface SpecOwner {
  readonly key: string;
  readonly driver: string;
  readonly category: string;
  readonly nodes: ReadonlyArray<SpecNode>;
  readonly actions: ReadonlyArray<SpecAction>;
}

// The kinds that remove their owner whole (the drivers' manifest).
export const OWNER_REMOVALS: ReadonlySet<string> = new Set([
  "Uninstall",
  "RemoveLeftovers",
  "TrashOriginal",
  "TrashRepo",
  "DeleteInstance",
]);

const frees = option(nat(5000), { nil: null, freq: 6 });

interface ActionDraft {
  readonly at: string | null;
  readonly whole: boolean;
  readonly frees: number | null;
  readonly due?: boolean;
  readonly preselect?: boolean;
  readonly lost?: boolean;
  readonly alternativeOf?: string | null;
  readonly reportOnly?: boolean;
  readonly reason?: string | null;
}

// Sizes are drawn in MB, so both of the panel's units (MB, GB) show.
const MB = 1_000_000;

const made = (key: string, kind: string, name: string, draft: ActionDraft): SpecAction => ({
  id: `${key}#${name}`,
  kind,
  node: draft.at,
  whole: draft.whole,
  frees: draft.frees === null ? null : draft.frees * MB,
  due: draft.due ?? true,
  preselect: draft.preselect ?? false,
  lost: draft.lost ?? false,
  alternativeOf: draft.alternativeOf ?? null,
  reportOnly: draft.reportOnly ?? false,
  reason: draft.reason ?? null,
});

const node = (id: string, parent: string | null, facts: SpecNode["facts"]): SpecNode => ({
  id,
  parent,
  facts,
});

// ---- repositories ---------------------------------------------------------------

const worktreeArb = record({
  linked: boolean(),
  deps: option(record({ frees, due: boolean() }), { nil: null }),
  build: option(record({ frees, due: boolean() }), { nil: undefined }),
  remove: record({ frees, due: boolean(), lost: boolean() }),
});

const branchArb = record({
  due: boolean(),
  lost: boolean(),
  remote: option(record({ due: boolean(), lost: boolean() }), { nil: null }),
});

const repoArb = record({
  driver: constant("repos" as const),
  worktrees: array(worktreeArb, { minLength: 1, maxLength: 3 }),
  branches: array(branchArb, { maxLength: 2 }),
  gc: option(record({ frees, due: boolean() }), { nil: null }),
  removal: option(record({ frees, due: boolean() }), { nil: null }),
  // Never archived: trashed without an archive (TrashRepo).
  unarchived: boolean(),
  // Build products the graph has no node for (placed at none).
  loose: option(frees, { nil: undefined }),
  ignored: option(frees, { nil: undefined }),
  // Its removal withheld (without one offered), with why.
  withheld: withheldArb,
});

type RepoDraft = typeof repoArb extends Arbitrary<infer T> ? T : never;
type WorktreeDraft = RepoDraft["worktrees"][number];

const worktreeParts = (key: string, draft: WorktreeDraft, at: number) => {
  const wt = `worktree:/w/${at}`;
  const linked = at > 0 && draft.linked;
  const nodes = [
    node(wt, "repo", {
      _tag: "Worktree",
      path: `/w/${at}`,
      main: !linked,
      branch: `b${at}`,
      dirty: 0,
    }),
    ...(draft.deps === null
      ? []
      : [node(`deps:${at}`, wt, { _tag: "Dependencies", tool: "pnpm" })]),
    ...(draft.build === undefined ? [] : [node(`build:${at}`, wt, { _tag: "BuildArtifacts" })]),
  ];
  const actions = [
    ...(linked
      ? [made(key, "RemoveWorktree", `wt${at}`, { at: wt, whole: true, ...draft.remove })]
      : []),
    ...(draft.deps === null
      ? []
      : [
          made(key, "RemoveDependencies", `deps${at}`, {
            at: `deps:${at}`,
            whole: true,
            ...draft.deps,
          }),
        ]),
    ...(draft.build === undefined
      ? []
      : [
          made(key, "RemoveArtifacts", `build${at}`, {
            at: `build:${at}`,
            whole: true,
            ...draft.build,
          }),
        ]),
  ];
  return { nodes, actions };
};

const branchParts = (key: string, draft: RepoDraft["branches"][number], at: number) => {
  const branch = `branch:b${at}`;
  const remote = draft.remote;
  const nodes = [
    node(branch, "repo", {
      _tag: "Branch",
      name: `b${at}`,
      pr: null,
      upstream: null,
      pushed: true,
    }),
    ...(remote === null
      ? []
      : [
          node(`remote:b${at}`, branch, { _tag: "RemoteBranch", remote: "origin", name: `b${at}` }),
        ]),
  ];
  const actions = [
    made(key, "DeleteLocalBranch", `branch${at}`, { at: branch, whole: true, frees: 0, ...draft }),
    ...(remote === null
      ? []
      : [
          made(key, "DeleteRemoteBranch", `remote${at}`, {
            at: `remote:b${at}`,
            whole: true,
            frees: 0,
            ...remote,
          }),
        ]),
  ];
  return { nodes, actions };
};

const repoOf = (key: string, draft: RepoDraft): SpecOwner => {
  const worktrees = draft.worktrees.map((one, at) => worktreeParts(key, one, at));
  const branches = draft.branches.map((one, at) => branchParts(key, one, at));
  const { gc, removal } = draft;
  const own = [
    ...(gc === null ? [] : [made(key, "GitGc", "gc", { at: "repo", whole: false, ...gc })]),
    ...(removal === null
      ? []
      : draft.unarchived
        ? [made(key, "TrashRepo", "trash", { at: "repo", whole: true, lost: true, ...removal })]
        : [
            made(key, "Archive", "archive", {
              at: "repo",
              whole: false,
              frees: 0,
              due: removal.due,
            }),
            made(key, "TrashOriginal", "trash", {
              at: "repo",
              whole: true,
              lost: true,
              ...removal,
            }),
          ]),
    ...(draft.loose === undefined
      ? []
      : [made(key, "RemoveArtifacts", "loose", { at: null, whole: false, frees: draft.loose })]),
    ...(removal === null ? withheldOf(key, "RemovalWithheld", draft.withheld) : []),
    ...(draft.ignored === undefined
      ? []
      : [
          made(key, "TrashIgnored", "ignored", {
            at: "worktree:/w/0",
            whole: false,
            frees: draft.ignored,
            due: false,
            lost: true,
          }),
        ]),
  ];
  return {
    key,
    driver: "repos",
    category: "Repos",
    nodes: [
      node("repo", null, { _tag: "Repo" }),
      ...[...worktrees, ...branches].flatMap((one) => one.nodes),
    ],
    actions: [...own, ...[...worktrees, ...branches].flatMap((one) => one.actions)],
  };
};

// ---- apps -------------------------------------------------------------------------

const appArb = record({
  driver: constant("appFootprint" as const),
  caches: option(frees, { nil: undefined }),
  offline: option(frees, { nil: undefined }),
  old: option(frees, { nil: undefined }),
  reset: option(frees, { nil: undefined }),
  uninstall: option(nat(9000), { nil: undefined }),
  notice: boolean(),
  // Its driver's light pick, either way; gone, only its leftovers to remove.
  light: boolean(),
  gone: boolean(),
  // Its deletion withheld (none offered), with why.
  withheld: withheldArb,
});

type AppDraft = typeof appArb extends Arbitrary<infer T> ? T : never;

const appOf = (key: string, draft: AppDraft): SpecOwner => {
  const optional = (
    value: number | null | undefined,
    kind: string,
    name: string,
    more: Partial<ActionDraft> = {},
  ) =>
    value === undefined
      ? []
      : [made(key, kind, name, { at: null, whole: false, frees: value, ...more })];
  const caches = optional(draft.caches, "ClearCaches", "caches", { preselect: draft.light });
  const withheld = draft.gone ? [] : withheldOf(key, "UninstallWithheld", draft.withheld);
  const uninstall =
    draft.uninstall === undefined || withheld.length > 0
      ? []
      : [
          made(key, draft.gone ? "RemoveLeftovers" : "Uninstall", "uninstall", {
            at: "app",
            whole: true,
            frees: draft.uninstall,
            lost: true,
            alternativeOf: caches[0]?.id ?? null,
          }),
        ];
  return {
    key,
    driver: "appFootprint",
    category: "Apps",
    nodes: uninstall.length === 0 ? [] : [node("app", null, { _tag: "Part", kind: "App" })],
    actions: [
      ...caches,
      ...optional(draft.offline, "ClearOfflineCaches", "offline", { preselect: !draft.light }),
      // Deeper by its driver's table, whatever its light pick.
      ...optional(draft.old, "RemoveOldVersions", "old", { preselect: draft.light }),
      ...optional(draft.reset, "ResetApp", "reset", { lost: true }),
      ...uninstall,
      ...withheld,
      ...(draft.notice ? optional(null, "Notice", "notice", { reportOnly: true }) : []),
    ],
  };
};

// ---- container engines ------------------------------------------------------------

const dockerArb = record({
  driver: constant("docker" as const),
  running: boolean(),
  dangling: option(frees, { nil: undefined }),
  cache: option(frees, { nil: undefined }),
  images: array(frees, { maxLength: 2 }),
  containers: array(frees, { maxLength: 1 }),
  // Volumes: in no stop, each removed only by hand.
  volumes: array(frees, { maxLength: 1 }),
  remove: option(nat(9000), { nil: undefined }),
  // The engine prunes its unused images where it lists none by itself.
  unused: option(frees, { nil: undefined }),
  // Its deletion withheld (running, or no command), with why.
  withheld: withheldArb,
  byHand: boolean(),
});

type DockerDraft = typeof dockerArb extends Arbitrary<infer T> ? T : never;

const runningEngine = (key: string, draft: DockerDraft) => {
  const top = "context:default";
  const nodes = [
    node(top, null, { _tag: "Part", kind: "Context" }),
    node("images", top, { _tag: "Part", kind: "Images" }),
    node("buildcache", top, { _tag: "BuildCache", bytes: 0, records: 1, idle: 1 }),
    node("containers", top, { _tag: "Part", kind: "Containers" }),
    ...(draft.dangling === undefined
      ? []
      : [node("images:dangling", "images", { _tag: "DanglingImages", count: 1, bytes: 0 })]),
    ...draft.images.map((_, at) => node(`image:${at}`, "images", { _tag: "Part", kind: "Image" })),
    ...draft.containers.map((_, at) =>
      node(`container:${at}`, "containers", { _tag: "Part", kind: "Container" }),
    ),
    ...(draft.volumes.length === 0
      ? []
      : [node("volumes", top, { _tag: "Part", kind: "Volumes" })]),
    ...draft.volumes.map((_, at) =>
      node(`volume:${at}`, "volumes", { _tag: "Part", kind: "Volume" }),
    ),
  ];
  const actions = [
    ...(draft.dangling === undefined
      ? []
      : [
          made(key, "PruneDanglingImages", "dangling", {
            at: "images:dangling",
            whole: true,
            frees: draft.dangling,
            preselect: true,
          }),
        ]),
    ...(draft.cache === undefined
      ? []
      : [
          made(key, "PruneBuildCache", "cache", {
            at: "buildcache",
            whole: false,
            frees: draft.cache,
            preselect: true,
          }),
        ]),
    ...(draft.unused === undefined
      ? []
      : [
          made(key, "PruneUnusedImages", "unused", {
            at: "images",
            whole: false,
            frees: draft.unused,
          }),
        ]),
    ...draft.images.map((value, at) =>
      made(key, "RemoveImage", `image${at}`, {
        at: `image:${at}`,
        whole: true,
        frees: value,
        due: false,
      }),
    ),
    ...draft.containers.map((value, at) =>
      made(key, "RemoveContainer", `container${at}`, {
        at: `container:${at}`,
        whole: true,
        frees: value,
        due: false,
        lost: true,
      }),
    ),
    ...draft.volumes.map((value, at) =>
      made(key, "RemoveVolume", `volume${at}`, {
        at: `volume:${at}`,
        whole: true,
        frees: value,
        due: false,
        lost: true,
      }),
    ),
  ];
  return { top, nodes, actions };
};

const dockerOf = (key: string, draft: DockerDraft): SpecOwner => {
  const engine = draft.running
    ? runningEngine(key, draft)
    : {
        top: "instance",
        nodes: [node("instance", null, { _tag: "Part", kind: "Context" })],
        actions: [],
      };
  const first = engine.actions[0]?.id ?? null;
  const remove =
    draft.remove === undefined
      ? []
      : [
          made(key, "DeleteInstance", "vm", {
            at: engine.top,
            whole: true,
            frees: draft.remove,
            lost: true,
            alternativeOf: first,
          }),
        ];
  const withheld =
    remove.length > 0
      ? []
      : withheldOf(key, draft.byHand ? "DeeperByHand" : "DeleteWithheld", draft.withheld);
  return {
    key,
    driver: "docker",
    category: "Docker",
    nodes: draft.running || remove.length > 0 ? engine.nodes : [],
    actions: [...engine.actions, ...remove, ...withheld],
  };
};

// ---- owners without a graph -------------------------------------------------------

const flatArb = record({
  driver: constantFrom("xcode" as const, "packageManagers" as const, "downloads" as const),
  first: frees,
  second: option(frees, { nil: undefined }),
  deeper: option(frees, { nil: undefined }),
  light: boolean(),
  // Its second action and the Deeper ways of it on one layer of a graph.
  layered: boolean(),
  // A second Deeper way of the same action.
  twice: boolean(),
});

type FlatDraft = typeof flatArb extends Arbitrary<infer T> ? T : never;

const FLAT: Record<string, readonly [string, string, string, string]> = {
  xcode: ["DevTools", "TrashDerivedData", "EraseSimulators", "DeleteSimulators"],
  packageManagers: ["Packages", "StorePrune", "ClearCache", "ClearCache"],
  downloads: ["Downloads", "TrashUsedInstaller", "TrashIdleDownload", "TrashIdleDownload"],
};

const flatOf = (key: string, draft: FlatDraft): SpecOwner => {
  const [category, first, second, deeper] = FLAT[draft.driver] ?? ["Unknown", "A", "B", "C"];
  const two =
    draft.second === undefined
      ? []
      : [
          made(key, second, "second", {
            at: draft.layered ? "part" : null,
            whole: false,
            frees: draft.second,
            preselect: !draft.light,
          }),
        ];
  const layer = draft.layered ? "part" : null;
  const deeperOf = (name: string, bytes: number | null) =>
    made(key, deeper, name, {
      at: layer,
      whole: false,
      frees: bytes,
      alternativeOf: two[0]?.id ?? null,
      lost: true,
    });
  const three =
    draft.deeper === undefined || two.length === 0
      ? []
      : [
          deeperOf("deeper", draft.deeper),
          ...(draft.twice
            ? [deeperOf("deeper2", draft.deeper === null ? null : draft.deeper + 1)]
            : []),
        ];
  return {
    key,
    driver: draft.driver,
    category,
    nodes: draft.layered
      ? [
          node("top", null, { _tag: "Part", kind: "Context" }),
          node("part", "top", { _tag: "Part", kind: "Part" }),
        ]
      : [],
    actions: [
      made(key, first, "first", {
        at: null,
        whole: false,
        frees: draft.first,
        preselect: draft.light,
      }),
      ...two,
      ...three,
    ],
  };
};

// An owner as drawn: plain data the oracles can hold, shrink and name.
export const draftArb = oneof(repoArb, appArb, dockerArb, flatArb);

export type Draft = RepoDraft | AppDraft | DockerDraft | FlatDraft;

export const draftsArb = array(draftArb, { minLength: 1, maxLength: 3 });

// The owner a draft describes, the `index`-th of its measurement.
export const specOf = (draft: Draft, index: number): SpecOwner => {
  if (draft.driver === "repos") return repoOf(`repos//w/r${index}`, draft);
  if (draft.driver === "appFootprint") return appOf(`appFootprint/app${index}`, draft);
  if (draft.driver === "docker") return dockerOf(`docker/engine${index}`, draft);
  return flatOf(`${draft.driver}/o${index}`, draft);
};

export const specsOf = (drafts: ReadonlyArray<Draft>) =>
  drafts.map((draft, index) => specOf(draft, index));
