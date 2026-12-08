// config.json `downloads`. Loaded without the driver (drivers/manifest.ts); no Node.
import { Schema } from "effect";
import { about, Days, defineSection, scanFields } from "../../../domain/configSection.ts";

export const DEFAULT_DOWNLOADS_INSTALLER_DAYS = 7;
export const DEFAULT_DOWNLOADS_IDLE_DAYS = 30;

export interface DownloadsConfig {
  // In days, as the driver judges last use.
  readonly installerDays: number;
  readonly idleDays: number;
}

export const downloadsSection = defineSection({
  schema: Schema.Struct({
    ...scanFields,
    installer_days: Schema.optionalKey(
      Days.annotate(
        about(
          `installers in ~/Downloads already opened, untouched this long (${DEFAULT_DOWNLOADS_INSTALLER_DAYS})`,
        ),
      ),
    ),
    idle_days: Schema.optionalKey(
      Days.annotate(
        about(`anything else in ~/Downloads untouched this long (${DEFAULT_DOWNLOADS_IDLE_DAYS})`),
      ),
    ),
  }),
  optional: true,
  about: "~/Downloads",
  folders: () => ({}),
  resolve: (section): DownloadsConfig => ({
    installerDays: section?.installer_days ?? DEFAULT_DOWNLOADS_INSTALLER_DAYS,
    idleDays: section?.idle_days ?? DEFAULT_DOWNLOADS_IDLE_DAYS,
  }),
});
