// An agent whose program is provably missing is a leftover: the strongest leftover signal there is.
import { isStrictlyUnder } from "../../../domain/paths.ts";
import type { Evidence } from "../../claim.ts";
import type { Classification } from "./classify.ts";
import type { InventoryIndex } from "./appIndex.ts";
import type { LaunchAgent } from "./inventory.ts";
import { neverALeftover } from "./protection.ts";

const byProgram = (agent: LaunchAgent, index: InventoryIndex) => {
  const program = agent.program;
  if (program === null) return null;
  const bundle = index.apps.find((app) => isStrictlyUnder(program, app.path));
  return bundle === undefined ? null : { bundle, program };
};

const byLabel = (label: string, index: InventoryIndex) => {
  const parts = label.toLowerCase().split(".");
  for (let length = parts.length; length >= 2; length -= 1) {
    const found = index.byId.get(parts.slice(0, length).join("."));
    if (found !== undefined) return found;
  }
  return null;
};

export const classifyAgent = (agent: LaunchAgent, index: InventoryIndex): Classification => {
  if (agent.label.toLowerCase().startsWith("com.apple.")) return { _tag: "Apple" };
  const evidenceOf = (program: LaunchAgent["program"]): Evidence | null =>
    program === null ? null : { _tag: "LaunchAgentProgram", label: agent.label, program };
  const running = byProgram(agent, index);
  if (running !== null) {
    const evidence = evidenceOf(running.program);
    if (evidence !== null)
      return { _tag: "Owned", app: index.top(running.bundle), strength: "Exact", evidence };
  }
  const labelled = byLabel(agent.label, index);
  if (labelled !== null) {
    const evidence: Evidence = {
      _tag: "BundleIdPrefix",
      bundleId: labelled.bundleId,
      name: agent.label,
    };
    return { _tag: "Owned", app: index.top(labelled), strength: "Heuristic", evidence };
  }
  const missing = evidenceOf(agent.program);
  if (!agent.programMissing || missing === null || neverALeftover(agent.label)) {
    return { _tag: "Unknown" };
  }
  return { _tag: "Leftover", identity: agent.label, evidence: missing, teamId: null, group: null };
};
