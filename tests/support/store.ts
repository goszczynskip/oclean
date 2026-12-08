// Runs `effect` against a fresh store on an in-memory database.
import { Effect } from "effect";
import { Store } from "../../src/store/Store.ts";

export const inStore = <A, E>(effect: Effect.Effect<A, E, Store>) =>
  Effect.runPromise(Effect.provide(effect, Store.layer(":memory:")));
