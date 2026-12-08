import { Clock, Effect } from "effect";
import { EpochSeconds } from "../domain/primitives.ts";

export const nowSeconds = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => EpochSeconds.make(Math.floor(millis / 1000))),
);
