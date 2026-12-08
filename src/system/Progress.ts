import { Context, Effect, Layer, Schema } from "effect";
import { MeasureEvent } from "../domain/measurePhase.ts";

const encodeLine = Schema.encodeSync(Schema.fromJsonString(MeasureEvent));

export interface ProgressApi {
  readonly emit: (event: MeasureEvent) => Effect.Effect<void>;
}

export class Progress extends Context.Service<Progress, ProgressApi>()("mac-cleanup/Progress") {
  static readonly silent = Layer.succeed(Progress, { emit: () => Effect.void });

  static readonly stderr = Layer.succeed(Progress, {
    emit: (event) =>
      Effect.sync(() => {
        process.stderr.write(`${encodeLine(event)}\n`);
      }),
  });

  static readonly layer = (report: boolean) => (report ? Progress.stderr : Progress.silent);
}
