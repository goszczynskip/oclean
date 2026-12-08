// Ignoring an owner keeps it: its entry goes into its driver's keep list (domain/keepList.ts), the
// one list the settings show as "Always keep"; un-ignoring takes that entry out.
import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { expand } from "../domain/config.ts";
import type { ConfigFile } from "../domain/configFile.ts";
import {
  type KeepEntry,
  itemKeyOf,
  keepEntries,
  keepEntryOf,
  keepLists,
  withKeepEntry,
} from "../domain/keepList.ts";
import { Refused } from "../errors.ts";
import { nowSeconds } from "../system/clock.ts";
import { ConfigFiles } from "../system/ConfigFiles.ts";
import { mayChange, Place } from "../system/Place.ts";
import { configKeptReason } from "../engine/kept.ts";
import { Store } from "../store/Store.ts";
import { keepListJson } from "./json.ts";
import { configAndStore } from "./layers.ts";
import { cleanup, runAndPrint } from "./shared.ts";

interface Change {
  readonly entry: KeepEntry;
  readonly on: boolean;
}

const keeping = keepLists.map(({ section }) => `${section}.keep`).join(", ");

const entryFor = (itemKey: string, home: string) => {
  const entry = keepEntryOf(itemKey, home);
  return entry === null
    ? Effect.fail(
        new Refused({
          message: `${itemKey}: no keep list can hold it (owners are kept by ${keeping}, as <driver>/<key>)`,
        }),
      )
    : Effect.succeed(entry);
};

const changeOf = (add: Option.Option<string>, remove: Option.Option<string>, home: string) => {
  if (Option.isSome(add) && Option.isSome(remove)) {
    return Effect.fail(new Refused({ message: "use --add or --remove, not both" }));
  }
  if (Option.isSome(add)) {
    return Effect.map(entryFor(add.value, home), (entry): Change => ({ entry, on: true }));
  }
  if (Option.isSome(remove)) {
    return Effect.map(entryFor(remove.value, home), (entry): Change => ({ entry, on: false }));
  }
  return Effect.succeed(null);
};

// Each entry with its item key, and what the newest measurement calls it.
const listed = (path: string, file: ConfigFile) =>
  Effect.gen(function* () {
    const at = expand((yield* Place).home);
    const entries = keepEntries(file).map((entry) =>
      Object.assign({}, entry, { key: itemKeyOf(entry, at) }),
    );
    const owners = yield* (yield* Store).latestOwners(entries.map((entry) => entry.key));
    return {
      path,
      entries: entries.map((entry) => {
        const owner = owners.find((one) => one.key === entry.key);
        return Object.assign({}, entry, {
          label: owner?.label ?? entry.value,
          category: owner?.category ?? null,
          path: owner?.path ?? null,
          reason: configKeptReason(entry.section),
        });
      }),
    };
  });

const program = (path: string, change: Change | null) =>
  Effect.gen(function* () {
    const files = yield* ConfigFiles;
    const file = yield* files.read(path);
    if (change === null) return yield* listed(path, file);
    yield* mayChange("changing what is kept");
    const next = withKeepEntry(file, change.entry, change.on, expand((yield* Place).home));
    const written = yield* files.write(path, next);
    yield* (yield* Store).syncConfigRevision(written, yield* nowSeconds);
    return yield* listed(path, written);
  });

const entryLine = (entry: KeepEntry & { readonly label: string }) =>
  `${entry.section}.keep: ${entry.value}${entry.label === entry.value ? "" : ` (${entry.label})`}`;

const keptText = (out: Effect.Success<ReturnType<typeof listed>>) =>
  out.entries.length === 0 ? "Nothing is kept." : out.entries.map(entryLine).join("\n");

export const ignoreCommand = Command.make(
  "ignore",
  {
    add: Flag.optional(Flag.String("add")).pipe(
      Flag.withDescription("Keep an owner for good, by its item key (<driver>/<key>)"),
    ),
    remove: Flag.optional(Flag.String("remove")).pipe(
      Flag.withDescription("Stop keeping an owner, by its item key (<driver>/<key>)"),
    ),
  },
  ({ add, remove }) =>
    Effect.gen(function* () {
      const { config } = yield* cleanup;
      const changed = Effect.gen(function* () {
        const change = yield* changeOf(add, remove, (yield* Place).home);
        return yield* program(config, change);
      });
      yield* runAndPrint(changed, { text: keptText, json: keepListJson }, configAndStore());
    }),
).pipe(
  Command.withDescription(
    `List what each driver's keep list keeps (${keeping}), or change it with --add / --remove <driver>/<key>`,
  ),
);
