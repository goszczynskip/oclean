// Last used, as far as macOS can tell: Spotlight's last-used date, or the newest state macOS writes
// while an app runs.
import { constants } from "node:fs";
import { access, readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { AbsolutePath, BundleId, EpochSeconds } from "../domain/primitives.ts";
import type { AppSighting } from "../domain/records.ts";
import { appIcon } from "./appIcon.ts";
import type { CommandFailed } from "../errors.ts";
import { exec } from "./exec.ts";
import { moveToFolder } from "./folderTrash.ts";
import type { PlaceApi } from "./Place.ts";

export interface AppsApi {
  // Every app in /Applications and ~/Applications, with when it was last used.
  readonly installed: Effect.Effect<ReadonlyArray<AppSighting>>;
  // Apps not opened since `before` (or never seen used), except those whose
  // bundle id is in `keep`.
  readonly unused: (
    before: EpochSeconds,
    keep: ReadonlyArray<BundleId>,
  ) => Effect.Effect<ReadonlyArray<AppSighting>>;
  // The app's CFBundleIdentifier; null if it has none, or none we accept.
  readonly bundleId: (app: AbsolutePath) => Effect.Effect<BundleId | null>;
  // When the app was last used, as far as macOS can tell; null if never seen.
  readonly lastUsed: (app: AbsolutePath) => Effect.Effect<EpochSeconds | null>;
  // Moving the app to the Trash takes an administrator's password: the app or
  // its folder is not the owner's to change (an App Store app, say).
  readonly needsPassword: (app: AbsolutePath) => Effect.Effect<boolean>;
  // The app is open now.
  readonly isRunning: (app: AbsolutePath) => Effect.Effect<boolean>;
  // To the Trash through Finder, which asks for the password when it is needed.
  readonly trash: (app: AbsolutePath) => Effect.Effect<void, CommandFailed>;
  // The app's icon as a base64 PNG, or null.
  readonly icon: (app: AbsolutePath) => Effect.Effect<string | null>;
}

const mtime = (path: string) =>
  stat(path).then(
    (info): number | null => Math.floor(info.mtimeMs / 1000),
    () => null,
  );

const spotlightLastUsed = (app: string) =>
  exec("mdls", ["-name", "kMDItemLastUsedDate", "-raw", app]).pipe(
    Effect.map((raw) => {
      const parsed = Date.parse(raw.trim().replace(" ", "T").replace(" +0000", "Z"));
      return Number.isNaN(parsed) ? null : Math.floor(parsed / 1000);
    }),
    Effect.orElseSucceed(() => null),
  );

const stateFiles = (home: string, bundle: string) => {
  const library = join(home, "Library");
  return [
    join(library, "Saved Application State", `${bundle}.savedState`),
    join(library, "Containers", bundle, "Data/Library/Preferences"),
    join(library, "Preferences", `${bundle}.plist`),
    join(library, "HTTPStorages", bundle),
  ];
};

const decodeBundleId = Schema.decodeUnknownOption(BundleId);

// The app's identity, from its Info.plist; never guessed from its name or path.
export const bundleIdOf = (app: string): Effect.Effect<BundleId | null> =>
  exec("defaults", ["read", join(app, "Contents/Info"), "CFBundleIdentifier"]).pipe(
    Effect.map((out) => Option.getOrNull(decodeBundleId(out.trim()))),
    Effect.orElseSucceed(() => null),
  );

const lastUsedOf = (home: string, app: string, bundle: BundleId | null) =>
  Effect.gen(function* () {
    const spotlight = yield* spotlightLastUsed(app);
    const states =
      bundle === null
        ? []
        : yield* Effect.promise(() =>
            Promise.all(stateFiles(home, bundle).map((file) => mtime(file))),
          );
    const times = [spotlight, ...states].filter((time) => time !== null);
    return times.length === 0 ? null : EpochSeconds.make(Math.max(...times));
  });

const appsIn = (dir: string) =>
  Effect.promise(() =>
    readdir(dir).then(
      (names) => names.filter((name) => name.endsWith(".app")).map((name) => join(dir, name)),
      () => [],
    ),
  );

// An app without a bundle id is not one we can keep track of: it is left out.
const sighting = (home: string, app: string) =>
  Effect.gen(function* () {
    const bundleId = yield* bundleIdOf(app);
    if (bundleId === null) return [];
    const used = yield* lastUsedOf(home, app, bundleId);
    // The bundle's mtime is its install or update date: context, not usage.
    const modified = (yield* Effect.promise(() => mtime(app))) ?? 0;
    const seen: AppSighting = {
      path: AbsolutePath.make(app),
      bundleId,
      lastUsed: used,
      modified: EpochSeconds.make(modified),
    };
    return [seen];
  });

// The app's name as Finder shows it: the bundle's name without `.app`.
export const appName = (app: string) => (app.split("/").at(-1) ?? "").replace(/\.app$/, "");

// Where apps are: a confined program's are only those under its home.
const appFolders = (place: PlaceApi) =>
  place.confined
    ? [join(place.home, "Applications")]
    : ["/Applications", join(place.home, "Applications")];

const installed = (place: PlaceApi, keep: ReadonlyArray<BundleId>) =>
  Effect.gen(function* () {
    const { home } = place;
    const dirs = appFolders(place);
    const apps = (yield* Effect.forEach(dirs, appsIn)).flat().toSorted();
    const seen = yield* Effect.forEach(apps, (app) => sighting(home, app), { concurrency: 8 });
    return seen.flat().filter((app) => !keep.includes(app.bundleId));
  });

const writable = (path: string) =>
  access(path, constants.W_OK).then(
    () => true,
    () => false,
  );

const needsPassword = (app: AbsolutePath) =>
  Effect.promise(async () => !((await writable(app)) && (await writable(dirname(app)))));

// Any process running from inside the bundle.
const isRunning = (app: AbsolutePath) =>
  exec("pgrep", ["-f", "--", `${app}/Contents/`]).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

// The path goes in as an argument, not inside the script's text.
const trash = (app: AbsolutePath) =>
  exec("osascript", [
    "-e",
    "on run argv",
    "-e",
    'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)',
    "-e",
    "end run",
    app,
  ]).pipe(Effect.asVoid);

// The apps not opened since `before` (or never seen used), except those
// whose bundle id is in `keep`.
const unusedAmong = (
  seen: ReadonlyArray<AppSighting>,
  before: EpochSeconds,
  keep: ReadonlyArray<BundleId>,
) =>
  seen.filter(
    (app) => !keep.includes(app.bundleId) && (app.lastUsed === null || app.lastUsed < before),
  );

const trashFor = (place: PlaceApi) => {
  const folder = place.trash;
  if (folder === null) return trash;
  const move = moveToFolder({ home: place.home, folder });
  return (app: AbsolutePath) => Effect.asVoid(move([app]));
};

export class Apps extends Context.Service<Apps, AppsApi>()("mac-cleanup/Apps") {
  // The apps where the program works (Place.ts): a confined program's Trash
  // is a folder under its home, never Finder's.
  static readonly layer = (place: PlaceApi) =>
    Layer.succeed(Apps, {
      installed: installed(place, []),
      unused: (before, keep) =>
        installed(place, []).pipe(Effect.map((seen) => unusedAmong(seen, before, keep))),
      bundleId: bundleIdOf,
      lastUsed: (app) =>
        bundleIdOf(app).pipe(Effect.flatMap((bundle) => lastUsedOf(place.home, app, bundle))),
      needsPassword,
      isRunning,
      trash: trashFor(place),
      icon: appIcon,
    });
}
