import type { ToolUsage } from "../../rpc.ts";
import type { MeasureItem } from "../../rpc.ts";

// The tools a runtime manager's versions run.
const RUNTIME_TOOLS: Readonly<Record<string, ReadonlyArray<string>>> = {
  nvm: ["npm", "pnpm", "yarn", "bun"],
  pyenv: ["uv", "pip", "poetry", "pipenv", "pdm"],
  uv: ["uv", "pip", "poetry", "pipenv", "pdm"],
  rustup: ["cargo"],
};

const ownerKeyOf = (item: Pick<MeasureItem, "key">) => {
  const slash = item.key.indexOf("/");
  return slash === -1
    ? { driver: "", key: item.key }
    : { driver: item.key.slice(0, slash), key: item.key.slice(slash + 1) };
};

const toolsOf = (item: Pick<MeasureItem, "key">): ReadonlyArray<string> => {
  const { driver, key } = ownerKeyOf(item);
  if (driver === "packageManagers") return [key];
  if (driver === "runtimes") return RUNTIME_TOOLS[key] ?? [];
  return [];
};

const repos = (count: number) => (count === 1 ? "1 repo" : `${count} repos`);

const usageWords = (usage: ToolUsage) =>
  usage.idle > 0
    ? `${usage.tool}: used by ${repos(usage.repos)}, ${usage.idle} idle`
    : `${usage.tool}: used by ${repos(usage.repos)}`;

// "pnpm: used by 14 repos, 3 idle"; null when no repository uses its tools
// (or the measurement did not say).
export const usedByOf = (
  item: Pick<MeasureItem, "key">,
  tools: ReadonlyArray<ToolUsage>,
): string | null => {
  const mine = toolsOf(item).flatMap((tool) => tools.filter((usage) => usage.tool === tool));
  return mine.length === 0 ? null : mine.map((usage) => usageWords(usage)).join(" · ");
};
