// What runs is never removed, for the published package (PR6; PR4 and PR5 in
// protection.oracle.test.ts): an installed package as system/Place.ts derives what runs from it,
// with its native dependency beside it, in a project's node_modules, a global prefix or OpenCode's
// plugin cache. None of the paths here falls under another protection rule (protection.oracle).
import { constantFrom, record } from "fast-check";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import { AbsolutePath } from "../../src/domain/primitives.ts";
import { protectionReason } from "../../src/engine/protection.ts";
import { runningParts } from "../../src/system/Place.ts";

const HOME = "/Users/o";

const segmentsOf = (path: string) => path.split("/").filter((one) => one !== "");

// Whether `path` is `root` or inside it, segment by segment.
const within = (path: string, root: string) => {
  const inner = segmentsOf(path);
  return segmentsOf(root).every((segment, at) => inner[at] === segment);
};

// Where npm or OpenCode puts the package: a project's dependencies, a global prefix, OpenCode's
// plugin cache (`@goszczu/oclean@latest` cached as npm/@goszczu/oclean@latest/<time>/node_modules,
// as OpenCode lays out a scoped spec). The package sits in its scope folder, @goszczu, and its
// native dependency beside that, in the same node_modules.
const PREFIXES = [
  `${HOME}/Workspace/tool/node_modules`,
  "/opt/homebrew/lib/node_modules",
  `${HOME}/.cache/opencode/npm/@goszczu/oclean@latest/1796504793170/node_modules`,
] as const;

// A path near the installed package: in it, in its dependency, the folders holding them (the
// scope folder too: removing it removes the package), and neighbours that are not what runs:
// another package in the same scope, and an unscoped `oclean`, which is someone else's.
const NEAR_PACKAGE = [
  "@goszczu/oclean",
  "@goszczu/oclean/dist",
  "@goszczu/oclean/dist/cli.js",
  "@goszczu/oclean/drizzle",
  "@goszczu",
  "@goszczu/other",
  "@goszczu/ocleanx",
  "oclean",
  "better-sqlite3",
  "better-sqlite3/build",
  ".",
  "..",
  "left-pad",
  "ocleanx",
  "../src",
] as const;

interface Packaged {
  readonly prefix: number;
  readonly near: (typeof NEAR_PACKAGE)[number];
}

const packagedArb = record({
  prefix: constantFrom(0, 1, 2),
  near: constantFrom(...NEAR_PACKAGE),
});

const prefixOf = (packaged: Packaged) => PREFIXES[packaged.prefix] ?? PREFIXES[0];

const packagedPath = (packaged: Packaged) => {
  const prefix = prefixOf(packaged);
  if (packaged.near === ".") return prefix;
  if (packaged.near === "..") return prefix.slice(0, prefix.lastIndexOf("/"));
  if (packaged.near === "../src") return `${prefix.slice(0, prefix.lastIndexOf("/"))}/src`;
  return `${prefix}/${packaged.near}`;
};

// The parts of an installed package, as system/Place.ts derives them from where it runs.
const packagedParts = (packaged: Packaged) =>
  runningParts({
    pkg: `${prefixOf(packaged)}/@goszczu/oclean`,
    dependencies: [`${prefixOf(packaged)}/better-sqlite3`],
    node: "/opt/homebrew/Cellar/node/24.12.0/bin/node",
    state: `${HOME}/.local/state/mac-cleanup`,
    plugin: `${prefixOf(packaged)}/@goszczu/oclean`,
    host: "/Applications/OpenCode.app/Contents/MacOS/OpenCode",
  });

oracleProperty<Packaged, null>({
  id: "protection-running-packaged",
  law: {
    statement:
      "For an installed package (a project's node_modules, a global prefix, OpenCode's plugin cache), what runs is the package with its dist/, its native dependency beside it, and the folders holding them (its scope folder @goszczu among them): protectionReason refuses exactly those and what is in them (PR6); another package in the same node_modules or the same scope, a look-alike (@goszczu/ocleanx, an unscoped oclean) and the project's own source are not refused for it",
    authority:
      'Owner decision 2026-12-05 "never break itself", for the published package as for the checkout: an idle project\'s node_modules that holds the installed plugin is what runs, and so is better-sqlite3 beside it; the package is @goszczu/oclean (owner decision 2026-12-08, npm refused the unscoped name)',
    limits:
      "Three prefixes, fifteen nearby paths; the paths do not exist here, so their real paths are themselves",
  },
  owns: ["src/system/Place.ts#runningParts", "src/engine/protection.ts#protectionReason"],
  histories: {
    arbitrary: packagedArb,
    runs: 200,
    fixedSeeds: [1, 2],
    fixed: [
      {
        name: "the plugin's bundle in OpenCode's cache",
        history: { prefix: 2, near: "@goszczu/oclean/dist" },
      },
      { name: "a project's node_modules holding it", history: { prefix: 0, near: "." } },
      { name: "the native dependency", history: { prefix: 1, near: "better-sqlite3" } },
      { name: "the scope folder holding it", history: { prefix: 2, near: "@goszczu" } },
      { name: "another package in its scope", history: { prefix: 1, near: "@goszczu/other" } },
      { name: "an unscoped oclean, someone else's", history: { prefix: 0, near: "oclean" } },
      { name: "another package beside it", history: { prefix: 0, near: "left-pad" } },
      { name: "the project's own source", history: { prefix: 0, near: "../src" } },
    ],
  },
  model: () => null,
  driver: recording((packaged: Packaged, observe) => {
    const path = AbsolutePath.make(packagedPath(packaged));
    observe(
      "reason",
      protectionReason(path, { home: AbsolutePath.make(HOME), running: packagedParts(packaged) }),
    );
  }),
  check: (packaged, observations) => {
    const thrown = thrownVerdict(observations);
    if (thrown !== null) return thrown;
    const reason = observations.find((one) => one.checkpoint === "reason")?.value;
    const path = packagedPath(packaged);
    const prefix = prefixOf(packaged);
    const runs = [`${prefix}/@goszczu/oclean`, `${prefix}/better-sqlite3`].some(
      (part) => within(path, part) || within(part, path),
    );
    const named = typeof reason === "string" && reason.includes("the running cleanup");
    return (
      differs(
        "reason",
        "PR6 an installed package, its native dependency and the folders holding them are never removed; its neighbours are not protected for it; the reason names what protects it",
        { refused: reason !== null, named: reason === null || named },
        { refused: runs, named: true },
      ) ?? pass
    );
  },
});
