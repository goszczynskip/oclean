// A driver without its own `sources.<driver>` key follows the older category switches
// (engine/switches.ts maps them).
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { switchedDrivers } from "../engine/drivers/manifest.ts";

// Every driver but the residual, which only reports (drivers/manifest.ts).
export const DriverSwitch = Schema.Literals(switchedDrivers);
export type DriverSwitch = typeof DriverSwitch.Type;

export const driverSwitches = DriverSwitch.literals;

// The keys of `sources` as config.json writes them, one optional boolean each.
export const driverSwitchFields = Object.fromEntries(
  driverSwitches.map((driver) => [driver, Schema.optionalKey(Schema.Boolean)]),
) as { readonly [K in DriverSwitch]: Schema.optionalKey<Schema.Boolean> };

export const isDriverSwitch = Schema.is(DriverSwitch);

// The drivers config.json names, with what it says of each.
export const driversOf = (
  sources: Partial<Readonly<Record<DriverSwitch, boolean | undefined>>> | undefined,
): Partial<Readonly<Record<DriverSwitch, boolean>>> =>
  Object.fromEntries(
    driverSwitches.flatMap((driver) => {
      const on = sources?.[driver];
      return on === undefined ? [] : [[driver, on]];
    }),
  );
