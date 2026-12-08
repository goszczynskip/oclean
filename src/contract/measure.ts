// No Node here.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { MeasureView, VolumeView } from "../domain/measure.ts";
import { ItemsView } from "../domain/measureItem.ts";
import { MeasureEvent } from "../domain/measurePhase.ts";

export const MeasureJson = Schema.NullOr(MeasureView);
export type MeasureJson = typeof MeasureJson.Type;

export const ItemsJson = Schema.NullOr(ItemsView);
export type ItemsJson = typeof ItemsJson.Type;

// As Finder tells it: capacity, available (free, without purgeable) and
// purgeable, with what is derived from them.
export const VolumeJson = Schema.NullOr(VolumeView);
export type VolumeJson = typeof VolumeJson.Type;

// One line of `measure --progress` on stderr; any other line is something the
// CLI said (its reason, when it failed).
export const ProgressLine = Schema.fromJsonString(MeasureEvent);
