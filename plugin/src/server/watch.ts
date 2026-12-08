// The folder is watched rather than the file: editors that save by renaming a new file over the old
// one would end a watch on the file itself.
import { type FSWatcher, watch } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Data, Effect } from "effect";
import { type CliOptions, cliEnv, runCli } from "../cli.ts";
import { ConfigJson } from "../../../src/contract/config.ts";
import { defaultConfigPath, packageRootFrom } from "../../../src/ownFiles.ts";

const DEBOUNCE_MS = 100;

class WatchFailed extends Data.TaggedError("WatchFailed")<{ readonly message: string }> {}

// The config the CLI reads: the plugin's `config` option, else the CLI's own
// default for its package (src/system/ownFiles.ts), in the environment the
// plugin starts it with.
export const configPathOf = (options: CliOptions) =>
  options.config ??
  defaultConfigPath(
    packageRootFrom(dirname(options.main)) ?? resolve(dirname(options.main), ".."),
    cliEnv(options),
  );

const mtimeOf = (path: string) =>
  stat(path).then(
    (info) => info.mtimeMs,
    () => 0,
  );

// When the CLI last wrote its database or config.json changed (`at`), and
// when config.json alone did (`configAt`), in milliseconds. `watchedAt` is
// when the watcher last saw the config change, which an mtime may not show
// once a file was renamed over it.
export const changedTimestamps = (stateDir: string, configPath: string, watchedAt: number) =>
  Effect.promise(async () => {
    const [database, wal, config] = await Promise.all([
      mtimeOf(join(stateDir, "cleanup.db")),
      mtimeOf(join(stateDir, "cleanup.db-wal")),
      mtimeOf(configPath),
    ]);
    const configAt = Math.max(config, watchedAt);
    return { at: Math.max(database, wal, configAt), configAt };
  });

export interface ConfigWatch {
  readonly path: string;
  // When the watcher last saw config.json change, in milliseconds; 0 before.
  readonly changedAt: () => number;
}

// The CLI reads the config and records it if it changed. A file that does not
// pass the schema yet (an edit half made) fails here, quietly: the next save
// tries again, and the CLI keeps using the newest valid revision meanwhile.
const record = (options: CliOptions) => runCli(options, ["config"], ConfigJson).pipe(Effect.ignore);

// Calls `run` once events stop arriving for a moment: one save is often
// several events.
const debounce = (run: () => void) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    trigger: () => {
      clearTimeout(timer);
      timer = setTimeout(run, DEBOUNCE_MS);
    },
    cancel: () => clearTimeout(timer),
  };
};

const open = (path: string, onChange: () => void) =>
  Effect.try({
    try: () => {
      const later = debounce(onChange);
      const watcher: FSWatcher = watch(dirname(path), (_event, name) => {
        if (name === null || name === basename(path)) later.trigger();
      });
      // A folder that went away ends the watch rather than the process.
      watcher.on("error", () => watcher.close());
      watcher.on("close", () => later.cancel());
      return watcher;
    },
    catch: (cause) => new WatchFailed({ message: String(cause) }),
  });

// Watches config.json for as long as the plugin's scope lasts. Without its
// folder there is nothing to watch; the timestamps then come from mtimes only.
export const watchConfig = (options: CliOptions) =>
  Effect.gen(function* () {
    const path = configPathOf(options);
    // The watcher calls back outside any fiber: it forks with the plugin's services.
    const run = Effect.runForkWith(yield* Effect.context());
    let changedAt = 0;
    const onChange = () => {
      changedAt = Date.now();
      run(record(options));
    };
    yield* Effect.acquireRelease(open(path, onChange), (watcher) =>
      Effect.sync(() => watcher.close()),
    ).pipe(Effect.catchTag("WatchFailed", () => Effect.void));
    return { path, changedAt: () => changedAt } satisfies ConfigWatch;
  });
