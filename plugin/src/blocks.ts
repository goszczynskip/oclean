// The skill shows the same blocks (.agents/skills/mac-cleanup/SKILL.md).
import { Schema } from "effect";

export const Block = Schema.Union([
  Schema.Struct({ view: Schema.Literal("settings") }),
  Schema.Struct({
    view: Schema.Literal("run"),
    // null: the newest run.
    run: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  // A merged pull request's cleanup, with its Clean button.
  Schema.Struct({ view: Schema.Literal("pr"), session: Schema.String }),
]);

export const decodeBlock = Schema.decodeUnknownOption(Schema.fromJsonString(Block));
