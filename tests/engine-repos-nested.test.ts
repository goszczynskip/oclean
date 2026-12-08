// Laws N1, N2 (owner report 2026-12-05: ~/Documents/ChatGPT/onewill holds brand-hub, so its
// "Remove repo" was withheld, "contains a nested repository"): a repository whose nested
// repositories could each go by themselves is removed with them as one way, its removal naming
// them, due only when each is idle too, and the engine refuses none of it (N1); when one of them
// could not, the outer one is withheld, the reason naming that one and why (N2).
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect } from "effect";
import { AbsolutePath, EpochSeconds } from "../src/domain/primitives.ts";
import { Store } from "../src/store/Store.ts";
import { fresh, surveyed, withheldRemovals } from "./support/repos.ts";
import { START, WORKSPACE } from "./support/world.ts";

const OUTER = `${WORKSPACE}/onewill`;
const INNER = `${OUTER}/brand-hub`;

const removalOf = (found: Awaited<ReturnType<typeof surveyed>>) =>
  found.proposals.find((one) => one.kind === "TrashOriginal" && one.targets[0] === OUTER);

describe("law N1: a repository goes with the repositories inside it", () => {
  test("both idle: the removal takes brand-hub along, names it, and is due", async () => {
    const env = await fresh((world) => {
      world.add(OUTER, 120, START);
      world.add(INNER, 120, START);
    });
    const found = await surveyed(env);
    const removal = removalOf(found);
    assert.ok(removal, "onewill's removal is offered");
    assert.deepEqual(removal.targets, [OUTER, INNER]);
    assert.deepEqual(removal.effect, { _tag: "Trash", paths: [OUTER] });
    assert.match(removal.why, /With the repositories inside it: brand-hub\./);
    assert.notEqual(removal.due, false);
    assert.deepEqual(withheldRemovals(found), []);
    assert.deepEqual(found.refused, []);
    await env.dispose();
  });

  test("brand-hub in use: onewill's removal is offered, never due", async () => {
    const env = await fresh((world) => {
      world.add(OUTER, 120, START);
      world.add(INNER, 2, START);
    });
    const found = await surveyed(env);
    assert.equal(removalOf(found)?.due, false);
    assert.deepEqual(found.refused, []);
    await env.dispose();
  });
});

describe("law N2: a nested repository that could not go keeps the outer one, named", () => {
  test("brand-hub held: onewill is withheld, naming brand-hub and why", async () => {
    const env = await fresh((world) => {
      world.add(OUTER, 120, START);
      world.add(INNER, 120, START);
    });
    await env.run(
      Effect.gen(function* () {
        const until = EpochSeconds.make(START + 10);
        yield* (yield* Store).addRepoHold(
          AbsolutePath.make(INNER),
          "Cli",
          EpochSeconds.make(START),
          until,
        );
      }),
    );
    const found = await surveyed(env);
    assert.equal(removalOf(found), undefined);
    const reasons = withheldRemovals(found).filter((one) => one.path === OUTER);
    assert.deepEqual(
      reasons.map((one) => one.reason),
      ["contains a nested repository, brand-hub: kept (hold)"],
    );
    await env.dispose();
  });
});
