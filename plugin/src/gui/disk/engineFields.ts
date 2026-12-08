// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";

export const Risk = Schema.Literals(["Low", "Medium", "High", "External"]);
export type Risk = typeof Risk.Type;

export const Mode = Schema.Literals(["Default", "Deeper"]);
export type Mode = typeof Mode.Type;
