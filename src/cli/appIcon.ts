import { Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { AbsolutePath } from "../domain/primitives.ts";
import { cachedAppIcon } from "../system/appIcon.ts";
import { Place } from "../system/Place.ts";
import { Store } from "../store/Store.ts";
import { appIconsJson } from "./json.ts";
import { configAndStore } from "./layers.ts";
import { runAndPrint } from "./shared.ts";

const iconOf = (folder: string, bundle: string | undefined) =>
  bundle === undefined ? Effect.succeed(null) : cachedAppIcon(folder, AbsolutePath.make(bundle));

const icons = (paths: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const known = new Map(
      (yield* (yield* Store).knownBundles(paths)).map((one) => [one.path, one.bundle]),
    );
    const folder = (yield* Place).icons;
    return {
      icons: yield* Effect.forEach(
        paths,
        (path) => Effect.map(iconOf(folder, known.get(path)), (png) => ({ bundlePath: path, png })),
        { concurrency: 4 },
      ),
    };
  });

const iconsText = (out: Effect.Success<ReturnType<typeof icons>>) =>
  out.icons.map((one) => `${one.bundlePath}: ${one.png === null ? "none" : "png"}`).join("\n");

export const appIconCommand = Command.make(
  "app-icon",
  { paths: Argument.String("bundle").pipe(Argument.atLeast(1)) },
  ({ paths }) =>
    // Reads only the store, not the services a run needs.
    runAndPrint(icons(paths), { text: iconsText, json: appIconsJson }, configAndStore()),
).pipe(Command.withDescription("The icons of app bundles the newest measurement knows, as PNG"));
