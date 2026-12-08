// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { AbsolutePath, Bytes } from "./primitives.ts";

// What a step freed: Measured, the allocated blocks of its targets before it
// acted less those after (a cloud eviction measures each file the same way);
// Reported, what its tool said where measuring cannot tell (Docker's
// "reclaimed space" inside its VM disk, which does not shrink).
export const FreedHow = Schema.Literals(["Measured", "Reported"]);
export type FreedHow = typeof FreedHow.Type;
export const freedHows = FreedHow.literals;

export const Freed = Schema.Union(
  FreedHow.literals.map((how) => Schema.TaggedStruct(how, { bytes: Bytes })),
);
export type Freed = typeof Freed.Type;

export const measured = (bytes: number): Freed => ({
  _tag: "Measured",
  bytes: Bytes.make(Math.max(0, Math.round(bytes))),
});
export const reported = (bytes: number): Freed => ({
  _tag: "Reported",
  bytes: Bytes.make(Math.max(0, Math.round(bytes))),
});

// What a step that ran says it did: what it freed (null when nothing could
// tell) and a note (a remote branch that was already gone, "2 kept: …").
// Where the Trash put a path a step moved there: the run may empty exactly these
// (workflows/emptyTrash.ts).
export const TrashedPath = Schema.Struct({ path: AbsolutePath, trashed: AbsolutePath });
export type TrashedPath = typeof TrashedPath.Type;

export const StepOutcome = Schema.Struct({
  freed: Schema.NullOr(Freed),
  note: Schema.NullOr(Schema.String),
  // What it put in the Trash, and where; absent when it put nothing there.
  trashed: Schema.optionalKey(Schema.Array(TrashedPath)),
});
export type StepOutcome = typeof StepOutcome.Type;
export const noOutcome: StepOutcome = { freed: null, note: null };
