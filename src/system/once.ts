import { Deferred, Effect } from "effect";

export type Once<A, E> = (key: string, compute: Effect.Effect<A, E>) => Effect.Effect<A, E>;

export const once = <A, E>(): Once<A, E> => {
  const started = new Map<string, Deferred.Deferred<A, E>>();
  return (key, compute) =>
    Effect.suspend(() => {
      const known = started.get(key);
      if (known !== undefined) return Deferred.await(known);
      const outcome = Deferred.makeUnsafe<A, E>();
      started.set(key, outcome);
      return Effect.andThen(Deferred.into(compute, outcome), Deferred.await(outcome));
    });
};
