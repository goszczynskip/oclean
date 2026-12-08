// Runs without a config, so a client can offer its folders when making the first one.
import { existsSync } from "node:fs";
import { Effect } from "effect";
import { Command } from "effect/cli";
import { resolveConfig } from "../domain/config.ts";
import { DAY_SECONDS } from "../domain/primitives.ts";
import { ConfigFiles } from "../system/ConfigFiles.ts";
import { Place } from "../system/Place.ts";
import { discover, type DiscoverInput } from "../workflows/discover.ts";
import { renderDiscovery } from "./render.ts";
import { discoverJson } from "./json.ts";
import { configAndDisk } from "./layers.ts";
import { cleanup, runAndPrint } from "./shared.ts";

// The archive age and scan roots from the config, or defaults without one.
const inputFrom = (path: string) =>
  Effect.gen(function* () {
    const { home } = yield* Place;
    if (!existsSync(path)) {
      return { home, archiveAge: 90 * DAY_SECONDS, scanRoots: [] } satisfies DiscoverInput;
    }
    const config = resolveConfig(yield* (yield* ConfigFiles).read(path), home);
    return {
      home,
      archiveAge: config.repos.archiveAge,
      scanRoots: config.repos.roots,
    } satisfies DiscoverInput;
  });

export const discoverCommand = Command.make("discover", {}, () =>
  Effect.gen(function* () {
    const { config } = yield* cleanup;
    const program = inputFrom(config).pipe(Effect.flatMap(discover));
    // Needs only the disk and git, not the services a run needs.
    yield* runAndPrint(program, { text: renderDiscovery, json: discoverJson }, configAndDisk());
  }),
).pipe(
  Command.withDescription(
    "List the folders in your home directory that hold repositories, to pick scan roots and rules",
  ),
);
