import { Effect, Option, Ref } from "effect";

export interface Remembered<A> {
  readonly value: A;
  // The value is the one remembered, not a fresh one.
  readonly cached: boolean;
}

export const remember = <A, E>(work: Effect.Effect<A, E>) =>
  Effect.map(Ref.make(Option.none<A>()), (last) => ({
    peek: Ref.get(last).pipe(Effect.map(Option.getOrNull)),
    load: (refresh: boolean): Effect.Effect<Remembered<A>, E> =>
      Effect.gen(function* () {
        const known = yield* Ref.get(last);
        if (!refresh && Option.isSome(known)) return { value: known.value, cached: true };
        const value = yield* work;
        yield* Ref.set(last, Option.some(value));
        return { value, cached: false };
      }),
  }));
