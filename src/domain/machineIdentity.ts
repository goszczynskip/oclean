// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";

export const MachineId = Schema.NonEmptyString.pipe(Schema.brand("MachineId"));
export type MachineId = typeof MachineId.Type;

export const MachineIdentity = Schema.Struct({ id: MachineId, label: Schema.String });
export type MachineIdentity = typeof MachineIdentity.Type;
