// Derived from the measurement's graph (engine/graph.ts), never stored.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { NonNegativeInt } from "./primitives.ts";

export const ToolUsage = Schema.Struct({
  tool: Schema.String,
  repos: NonNegativeInt,
  idle: NonNegativeInt,
});
export type ToolUsage = typeof ToolUsage.Type;

export interface DependencyRow {
  // The repository's owner key.
  readonly owner: string;
  readonly tool: string;
  // Its removal is due.
  readonly idle: boolean;
}

// Per tool, the repositories using it and how many of them idly; the most
// used first.
export const toolUsageOf = (rows: ReadonlyArray<DependencyRow>): ReadonlyArray<ToolUsage> =>
  [...Map.groupBy(rows, (row) => row.tool)]
    .map(([tool, mine]) => {
      const repos = new Set(mine.map((row) => row.owner));
      // A repository is idle for a tool when every use of it there is.
      const busy = new Set(mine.filter((row) => !row.idle).map((row) => row.owner));
      return {
        tool,
        repos: NonNegativeInt.make(repos.size),
        idle: NonNegativeInt.make([...repos].filter((owner) => !busy.has(owner)).length),
      };
    })
    .toSorted((a, b) => b.repos - a.repos || a.tool.localeCompare(b.tool));
