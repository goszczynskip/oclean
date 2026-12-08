// config.json `xcode`. Loaded without the driver (drivers/manifest.ts); no Node.
import { Schema } from "effect";
import { about, Days, defineSection, scanFields } from "../../../domain/configSection.ts";
import { DAY_SECONDS } from "../../../domain/primitives.ts";

export const DEFAULT_SIMULATOR_DAYS = 90;

export interface XcodeConfig {
  // In seconds.
  readonly simulatorAge: number;
}

export const xcodeSection = defineSection({
  schema: Schema.Struct({
    ...scanFields,
    simulator_days: Schema.optionalKey(
      Days.annotate(about(`simulators unused this long are deleted (${DEFAULT_SIMULATOR_DAYS})`)),
    ),
  }),
  optional: true,
  about: "Xcode",
  folders: () => ({}),
  resolve: (section): XcodeConfig => ({
    simulatorAge: (section?.simulator_days ?? DEFAULT_SIMULATOR_DAYS) * DAY_SECONDS,
  }),
});
