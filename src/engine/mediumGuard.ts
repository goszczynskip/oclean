// Law M4 (owner decision 2026-12-08): a step acts only on the medium it was planned on. The engine
// adds the SameMedium guard to every proposal that acts, with each path's medium and mount as the
// plan saw them (domain/medium.ts); right before it acts, the mount table as it is now must say the
// same: a share unmounted or remounted, a disk swapped, a folder now a mount point, and it stops.
// Laws: tests/oracles/medium.oracle.test.ts (M4)
import { Effect } from "effect";
import { describeMedium, type MediumOf, mediumWords } from "../domain/medium.ts";
import type { ActionProposal } from "./action.ts";
import { fail, type Guard, pass, unknown } from "./guard.ts";
import type { GuardProbesApi } from "./guardEval.ts";
import { touched } from "./refusal.ts";

// The proposal with the medium each of its paths was planned on; a report runs nothing.
export const withMedium = (proposal: ActionProposal, mediumOf: MediumOf): ActionProposal => {
  if (proposal.effect._tag === "ReportOnly") return proposal;
  const paths = [...new Set([...proposal.targets, ...touched(proposal)])];
  const [first, ...rest] = paths.map((path) => {
    const at = mediumOf(path);
    return { path, medium: at.medium, mount: at.mount };
  });
  if (first === undefined) return proposal;
  const guard: Guard = { _tag: "SameMedium", places: [first, ...rest] };
  return { ...proposal, guards: [...proposal.guards, guard] };
};

// Each path is on the medium and mount it was planned on, by the mount table as it is now.
export const sameMedium = (
  probes: GuardProbesApi,
  planned: Extract<Guard, { _tag: "SameMedium" }>["places"],
) =>
  Effect.gen(function* () {
    for (const one of planned) {
      const now = yield* probes.medium(one.path);
      if (now === null) return unknown(`where ${one.path} is`);
      if (now.medium !== one.medium || now.mount !== one.mount) {
        return fail(
          `${one.path} is on ${describeMedium(now)} now, not on ${mediumWords(one.medium)} as when it was planned`,
        );
      }
    }
    return pass;
  });
