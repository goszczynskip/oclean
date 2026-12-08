// The selection oracle's fixed histories: one per bug the pilot found (B1–B5,
// D1, D2), each the measurement and clicks that showed it, and one per
// complaint of the owner's of 2026-12-05 (W3, P2, L5).
import type { Click } from "./panelDriver.ts";
import type { Draft } from "./owners.ts";

const click = (k: Click["k"], target: string, b = 0): Click => ({ k, a: 0, b, target });

const noRemove = { frees: null, due: false, lost: false };

// An idle repository: its archive and original, its dependencies not due.
const idle: Draft = {
  driver: "repos",
  withheld: undefined,
  worktrees: [
    { linked: false, deps: { frees: 300, due: false }, build: undefined, remove: noRemove },
  ],
  branches: [],
  gc: null,
  removal: { frees: 900, due: false },
  unarchived: false,
  loose: undefined,
  ignored: undefined,
};

const app: Draft = {
  driver: "appFootprint",
  withheld: undefined,
  caches: 2000,
  offline: 1000,
  old: undefined,
  reset: undefined,
  uninstall: 7000,
  notice: false,
  light: true,
  gone: false,
};

// An active repository: nothing due, its ignored files: no stops.
const active: Draft = {
  driver: "repos",
  withheld: undefined,
  worktrees: [
    { linked: false, deps: { frees: 800, due: false }, build: undefined, remove: noRemove },
  ],
  branches: [],
  gc: null,
  removal: null,
  unarchived: false,
  loose: undefined,
  ignored: 300,
};

const engine: Draft = {
  driver: "docker",
  withheld: undefined,
  byHand: false,
  running: true,
  dangling: 2000,
  cache: 4000,
  images: [5000],
  containers: [],
  volumes: [],
  remove: 9000,
  unused: undefined,
};

// A linked worktree with its branch (b1) checked out, the branch on its remote.
const merged: Draft = {
  driver: "repos",
  withheld: undefined,
  worktrees: [
    { linked: false, deps: null, build: undefined, remove: noRemove },
    {
      linked: true,
      deps: { frees: 700, due: true },
      build: undefined,
      remove: { frees: 1000, due: true, lost: false },
    },
  ],
  branches: [
    { due: true, lost: false, remote: null },
    { due: true, lost: false, remote: { due: true, lost: true } },
  ],
  gc: null,
  removal: null,
  unarchived: false,
  loose: undefined,
  ignored: undefined,
};

const flat = { deeper: undefined, layered: false, twice: false } as const;

const pnpm: Draft = { ...flat, driver: "packageManagers", first: null, second: 100, light: true };

const sims: Draft = {
  ...flat,
  driver: "xcode",
  first: 800,
  second: 500,
  deeper: 1500,
  light: true,
};

// An app with only its removal and what no stop takes; one with one action.
const resettable: Draft = {
  ...app,
  caches: undefined,
  offline: undefined,
  uninstall: 7000,
  reset: 500,
};
const cachesOnly: Draft = { ...app, offline: undefined, uninstall: undefined, caches: 300 };

// Two owners of 50 MB and 945 MB: "Clean 0.1 of 1.0 GB" at the units' edges.
const fifty: Draft = { ...pnpm, first: 50, second: undefined };
const rest: Draft = { ...pnpm, first: 945, second: undefined };

// Both ways of one item on one layer, the item with two Deeper ways.
const layered: Draft = { ...sims, layered: true, twice: true };

// An app the owner keeps: its Delete app withheld, with why.
const kept: Draft = { ...app, withheld: ["kept by apps.keep in config.json"] };

// What a gone app left: its removal its one stop.
const leftovers: Draft = {
  ...app,
  caches: undefined,
  offline: undefined,
  gone: true,
  uninstall: 1200,
};

export const FIXED: ReadonlyArray<{
  readonly name: string;
  readonly history: {
    readonly drafts: ReadonlyArray<Draft>;
    readonly clicks: ReadonlyArray<Click>;
  };
}> = [
  {
    name: "B1 Remove repo sends the archive with the original",
    history: {
      drafts: [idle],
      clicks: [click("stop", "repos//w/r0", 0), click("tick", "repos//w/r0"), click("cat", "")],
    },
  },
  {
    name: "B2 a row under Delete app is included, not sent apart",
    history: {
      drafts: [app],
      clicks: [
        click("stop", "appFootprint/app0", 1),
        click("stop", "appFootprint/app0", 2),
        click("tick", "appFootprint/app0#offline"),
        click("tick", "appFootprint/app0"),
      ],
    },
  },
  {
    name: "B3 an owner the server gave no stops has no segment",
    history: {
      drafts: [active, app],
      clicks: [
        click("tick", "repos//w/r0"),
        click("cat", ""),
        click("tick", "repos//w/r0#deps0"),
        click("tick", "repos//w/r0"),
      ],
    },
  },
  {
    name: "B4 Delete VM takes what is under it, only by its segment",
    history: {
      drafts: [engine],
      clicks: [
        click("tick", "docker/engine0"),
        click("stop", "docker/engine0", 2),
        click("tick", "docker/engine0#image0"),
        click("cat", ""),
      ],
    },
  },
  {
    name: "B5 a worktree's Safe is its node's server Safe stop",
    history: {
      drafts: [merged],
      clicks: [
        click("wt", "repos//w/r0/worktree:/w/1", 1),
        click("wt", "repos//w/r0/worktree:/w/1", 0),
        click("tick", "repos//w/r0#branch1"),
      ],
    },
  },
  {
    name: "D1 what only a tool knows reads at least",
    history: {
      drafts: [pnpm],
      clicks: [click("stop", "packageManagers/o0", 0), click("tick", "packageManagers/o0#second")],
    },
  },
  {
    name: "a stopless owner's checkbox is all once every row is",
    history: {
      drafts: [active],
      clicks: [click("tick", "repos//w/r0#deps0"), click("tick", "repos//w/r0#ignored")],
    },
  },
  {
    name: "a category keeps what is ticked of an owner it cannot put in",
    history: {
      drafts: [resettable],
      clicks: [click("tick", "appFootprint/app0#reset"), click("cat", "")],
    },
  },
  {
    name: "an app with one action is no row alone",
    history: { drafts: [cachesOnly], clicks: [click("stop", "appFootprint/app0", 0)] },
  },
  {
    name: "Clean's words at 50 MB of 995 MB",
    history: { drafts: [fifty, rest], clicks: [click("tick", "packageManagers/o0#first")] },
  },
  {
    name: "a layer takes one way of each item",
    history: {
      drafts: [layered],
      clicks: [
        click("tick", "xcode/o0/part"),
        click("tick", "xcode/o0#deeper2"),
        click("tick", "xcode/o0/part"),
        click("tick", "xcode/o0/part"),
        click("tick", "xcode/o0#deeper"),
        click("tick", "xcode/o0#second"),
      ],
    },
  },
  {
    name: "D2 the two ways of one item are exclusive",
    history: {
      drafts: [sims],
      clicks: [
        click("tick", "xcode/o0#second"),
        click("tick", "xcode/o0#deeper"),
        click("tick", "xcode/o0#second"),
      ],
    },
  },
  {
    name: "W3 a kept app's Delete app is greyed, with why, and no click picks it",
    history: {
      drafts: [kept, app],
      clicks: [
        click("stop", "appFootprint/app0", 2),
        click("preset", "", 3),
        click("stop", "appFootprint/app0", 1),
      ],
    },
  },
  {
    name: "P2 a category's depth puts each owner at its nearest stop, mixed once one is changed",
    history: {
      drafts: [app, cachesOnly],
      clicks: [
        click("preset", "", 3),
        click("preset", "", 2),
        click("tick", "appFootprint/app0#offline"),
        click("preset", "", 0),
      ],
    },
  },
  {
    name: "L5 leftovers read 0 of their removal before it is picked",
    history: { drafts: [leftovers], clicks: [click("stop", "appFootprint/app0", 0)] },
  },
];
