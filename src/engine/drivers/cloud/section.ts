// config.json `cloud`. Loaded without the driver (drivers/manifest.ts); no Node.
import { Schema } from "effect";
import { about, Days, defineSection, scanFields } from "../../../domain/configSection.ts";

export const DEFAULT_CLOUD_IDLE_DAYS = 90;

export interface CloudConfig {
  // In days, as the driver judges last use.
  readonly idleDays: number;
}

export const cloudSection = defineSection({
  schema: Schema.Struct({
    ...scanFields,
    idle_days: Schema.optionalKey(
      Days.annotate(
        about(
          `cloud files untouched this long are offered to be kept in the cloud only (${DEFAULT_CLOUD_IDLE_DAYS})`,
        ),
      ),
    ),
  }),
  optional: true,
  about: "cloud folders",
  folders: () => ({}),
  resolve: (section): CloudConfig => ({
    idleDays: section?.idle_days ?? DEFAULT_CLOUD_IDLE_DAYS,
  }),
});
