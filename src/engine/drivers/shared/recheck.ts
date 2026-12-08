import { Effect } from "effect";
import { human } from "../../../text/bytes.ts";
import type { ActionProposal } from "../../action.ts";
import { Walker } from "../../walker.ts";

// Growth the owner did not see, tolerated: a tenth more, or 100 MB.
const TOLERATED_SHARE = 0.1;
const TOLERATED_BYTES = 100_000_000;

export const grewMaterially = (planned: number, now: number): boolean =>
  now > planned + Math.max(planned * TOLERATED_SHARE, TOLERATED_BYTES);

export const stillAsPlanned = (action: ActionProposal) =>
  Effect.gen(function* () {
    const sizes = yield* (yield* Walker).size(action.targets);
    const found = [...sizes.values()];
    if (found.some((sized) => sized._tag === "Missing")) return "it is already gone";
    if (action.frees._tag !== "Known") return null;
    const now = found.reduce(
      (sum, sized) => sum + (sized._tag === "Measured" ? sized.bytes : 0),
      0,
    );
    const planned = action.frees.bytes;
    return grewMaterially(planned, now)
      ? `it holds ${human(now)} now, more than the ${human(planned)} planned`
      : null;
  });
