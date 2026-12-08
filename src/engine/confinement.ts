// A confined program (system/Place.ts) runs nothing that reaches beyond its home: no other tool's
// command, no iCloud eviction, no app uninstall or reset (they talk to launchd, Finder, Homebrew and
// cfprefsd), no push to a remote.
import { Match } from "effect";
import type { AbsolutePath } from "../domain/primitives.ts";
import type { ActionProposal } from "./action.ts";

const isAtOrBelow = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

// Tools that act only on the paths they are given.
const LOCAL_TOOLS: ReadonlySet<string> = new Set(["git", "rm"]);

// Kinds whose execution talks to more than their effect says.
const REACHING_KINDS: ReadonlySet<string> = new Set([
  "Uninstall",
  "ResetApp",
  "DeleteRemoteBranch",
]);

const toolRefusal = (argv: ReadonlyArray<string>, cwd: AbsolutePath | null, home: string) => {
  const [tool = "", ...args] = argv;
  if (!LOCAL_TOOLS.has(tool)) return `a confined cleanup runs no ${tool}`;
  if (args.includes("push")) return "a confined cleanup pushes nothing";
  if (cwd !== null && !isAtOrBelow(cwd, home)) return `${cwd} is outside ${home}`;
  const outside = args.find((arg) => arg.startsWith("/") && !isAtOrBelow(arg, home));
  return outside === undefined ? null : `${outside} is outside ${home}`;
};

// Why a confined program refuses the action; null when it may run.
export const confinedRefusal = (action: ActionProposal, home: AbsolutePath): string | null => {
  if (REACHING_KINDS.has(action.kind)) return `a confined cleanup does not ${action.kind}`;
  const outside = action.targets.find((target) => !isAtOrBelow(target, home));
  if (outside !== undefined) return `${outside} is outside ${home}`;
  return Match.valueTags(action.effect, {
    Trash: ({ paths }) =>
      paths.every((path) => isAtOrBelow(path, home))
        ? null
        : `the Trash would take what is outside ${home}`,
    ToolCommand: ({ argv, cwd }) => toolRefusal(argv, cwd, home),
    Evict: () => "a confined cleanup evicts nothing",
    ReportOnly: () => null,
  });
};
