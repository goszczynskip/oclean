// The agent's decide tool as the CLI sees it: what the owner said becomes
// exactly these flags. A Destructive step's confirmation reaches the CLI
// beside its Trash decision (the only place the CLI takes it, and without it
// the CLI refuses to decide such a step for the Trash), never with another
// decision.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Exit } from "effect";
import { applyArgs } from "../plugin/src/server/decisions.ts";
import { decideRequest } from "../plugin/src/server/tools.ts";
import { runView, stepView } from "./support/views.ts";

const HOME = "/Users/owner";

type Request = ReturnType<typeof decideRequest>;

const run = runView(
  [stepView("s5", "Proposed", { safety: "Destructive" }), stepView("s6", "Proposed")],
  "AwaitingConsent",
);

const argsOf = async (request: Request) => applyArgs(await Effect.runPromise(request)).join(" ");

const refused = async (request: Request) => Exit.isFailure(await Effect.runPromiseExit(request));

describe("cleanup_decide", () => {
  test("a confirmed Destructive step is decided for the Trash with its confirmation, and held", async () => {
    const args = await argsOf(
      decideRequest(run, { steps: ["s5"], decision: "trash", confirmDestructive: true }, HOME),
    );
    assert.equal(args, "apply --continue r7 --decide s5=trash --confirm-destructive s5 --hold");
  });

  test("a confirmation names exactly the steps decided with it", async () => {
    const args = await argsOf(
      decideRequest(
        run,
        { steps: ["s5", "s6"], decision: "trash", confirmDestructive: true },
        HOME,
      ),
    );
    assert.equal(
      args,
      "apply --continue r7 --decide s5=trash --decide s6=trash --confirm-destructive s5 --confirm-destructive s6 --hold",
    );
  });

  test("without the owner's confirmation nothing is confirmed", async () => {
    const args = await argsOf(decideRequest(run, { steps: ["s5"], decision: "trash" }, HOME));
    assert.equal(args, "apply --continue r7 --decide s5=trash --hold");
  });

  test("a confirmation beside any other decision is refused", async () => {
    for (const decision of ["keep-30", "later", "clear"] as const) {
      const request = decideRequest(
        run,
        { steps: ["s5"], decision, confirmDestructive: true },
        HOME,
      );
      assert.ok(await refused(request), decision);
    }
  });
});
