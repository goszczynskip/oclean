// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Effect, Match, Schema } from "effect";

export const Availability = Schema.Union([
  Schema.TaggedStruct("Available", { version: Schema.String }),
  Schema.TaggedStruct("Missing", { hint: Schema.String }),
  Schema.TaggedStruct("Unsupported", { reason: Schema.String }),
]);
export type Availability = typeof Availability.Type;

export const unsupported = (reason: string): Effect.Effect<Availability> =>
  Effect.succeed({ _tag: "Unsupported", reason });

// What a stub strategy says until its implementation is written.
export const NOT_IMPLEMENTED = "not implemented yet";

// Why the tool cannot be used; null when it can.
export const reasonUnavailable = (availability: Availability): string | null =>
  Match.valueTags(availability, {
    Available: () => null,
    Missing: ({ hint }) => hint,
    Unsupported: ({ reason }) => reason,
  });
