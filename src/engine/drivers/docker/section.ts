// config.json `docker`. Loaded without the driver (drivers/manifest.ts); no Node.
import { Schema } from "effect";
import { about, Days, defineSection, scanFields } from "../../../domain/configSection.ts";

export const DEFAULT_DOCKER_DAYS = 30;

export interface DockerConfig {
  // In days, as Docker's `until` filter and a PruneDocker step take them.
  readonly unusedDays: number;
  // Owner keys (an engine's VM, such as "colima/default") whose removal is never planned.
  readonly keep: ReadonlyArray<string>;
}

export const dockerSection = defineSection({
  schema: Schema.Struct({
    ...scanFields,
    keep: Schema.optionalKey(
      Schema.Array(Schema.NonEmptyString).annotate(
        about(
          "Docker engines and VMs never deleted, by owner key; the Disk panel's Ignore adds here",
        ),
      ),
    ),
    unused_days: Schema.optionalKey(
      Days.annotate(
        about(`Docker images and build cache unused this long are pruned (${DEFAULT_DOCKER_DAYS})`),
      ),
    ),
  }),
  optional: true,
  about: "Docker",
  keep: {
    driver: "docker",
    entryOf: (ownerKey) => ownerKey,
    ownerKeyOf: (entry) => entry,
    globs: false,
    entries: (section) => section?.keep ?? [],
  },
  folders: () => ({}),
  resolve: (section): DockerConfig => ({
    unusedDays: section?.unused_days ?? DEFAULT_DOCKER_DAYS,
    keep: section?.keep ?? [],
  }),
});
