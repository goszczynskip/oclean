// Complete only if every place that exists could be read: an app on a root that failed would look
// uninstalled. A missing place (no Setapp, no Homebrew) is no failure. Containers' metadata
// (.com.apple.containermanagerd.metadata.plist) is read key by key with `plutil -extract … raw`:
// `-convert json` fails on its data. A plist we may not read (no Full Disk Access) is Unreadable,
// never Missing.
import { constants } from "node:fs";
import { access, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Layer, Schema } from "effect";
import { AbsolutePath, BundleId } from "../../domain/primitives.ts";
import {
  AppInventory,
  type ContainerMetadata,
  type InstalledBundle,
  type Inventory,
  type MetadataRead,
} from "../drivers/appFootprint/inventory.ts";
import type { Store } from "../../store/Store.ts";
import type { Apps } from "../../system/Apps.ts";
import type { Settings } from "../../system/Settings.ts";
import { failed, Places, type PlacesApi } from "../../system/Places.ts";
import { detailsOf, launchAgentsOf, policyNow } from "./appDetails.ts";
import { AppGroupId, TeamId } from "../ids.ts";
import type { Runner } from "./guardProbes.ts";

const READ_MS = 10_000;
const CONCURRENCY = 8;
const NESTED = [
  "PlugIns",
  "Extensions",
  "Library/LoginItems",
  "Library/LaunchServices",
  "Helpers",
  "XPCServices",
  "Frameworks",
];
const BUNDLE = /\.(app|appex|xpc)$/;

// A confined program (system/Place.ts) sees only the apps under its home.
export const appRoots = (home: string, confined = false) => {
  const own = [
    { path: join(home, "Applications"), depth: 3 },
    { path: join(home, "Library/Application Support/Setapp/Applications"), depth: 2 },
  ];
  if (confined) return own;
  return [
    { path: "/Applications", depth: 3 },
    { path: "/System/Applications", depth: 2 },
    ...own,
    { path: "/opt/homebrew/Caskroom", depth: 3 },
    { path: "/usr/local/Caskroom", depth: 3 },
  ];
};

const InfoPlist = Schema.fromJsonString(
  Schema.Struct({
    CFBundleIdentifier: Schema.String,
    CFBundleName: Schema.optionalKey(Schema.String),
    CFBundleDisplayName: Schema.optionalKey(Schema.String),
    CFBundleExecutable: Schema.optionalKey(Schema.String),
  }),
);

const Entitlements = Schema.fromJsonString(
  Schema.Struct({
    "com.apple.developer.team-identifier": Schema.optionalKey(Schema.String),
    "com.apple.security.application-groups": Schema.optionalKey(Schema.Array(Schema.String)),
  }),
);

const errorCode = (cause: unknown) =>
  typeof cause === "object" && cause !== null && "code" in cause ? String(cause.code) : "unknown";

// The *.app bundles under a root, `depth` levels down; not inside a bundle,
// a Wrapper (an iOS app's outer folder counts) or the Trash, nor on a medium no driver works on
// (system/Places.ts). Null when the root exists but cannot be read.
const appsUnder = async (
  places: PlacesApi,
  root: string,
  depth: number,
): Promise<ReadonlyArray<string> | null> => {
  const listed = await places.tryList(root);
  if (failed(listed)) return listed.failed === "ENOENT" ? [] : null;
  const found: Array<string> = [];
  for (const { name } of listed) {
    const path = join(root, name);
    if (name.endsWith(".app")) found.push(path);
    else if (
      depth > 1 &&
      name !== "Wrapper" &&
      name !== ".Trash" &&
      places.enters(path) &&
      (await isDir(path))
    ) {
      found.push(...((await appsUnder(places, path, depth - 1)) ?? []));
    }
  }
  return found;
};

const isDir = (path: string) =>
  stat(path).then(
    (info) => info.isDirectory(),
    () => false,
  );

const nestedIn = async (app: string) => {
  const lists = await Promise.all(
    NESTED.map(async (folder) => {
      const dir = join(app, "Contents", folder);
      const names = await readdir(dir).catch((): Array<string> => []);
      return names.filter((name) => BUNDLE.test(name)).map((name) => join(dir, name));
    }),
  );
  return lists.flat();
};

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

const decodeWith = <A>(schema: Schema.Codec<A, string>, said: string | null) =>
  said === null
    ? null
    : Schema.decodeUnknownOption(schema)(said).pipe((one) =>
        one._tag === "Some" ? one.value : null,
      );

const said = (run: Runner, argv: readonly [string, ...Array<string>]) =>
  run(argv, READ_MS).pipe(
    Effect.map((outcome) =>
      outcome._tag === "Exited" && outcome.code === 0 ? outcome.stdout : null,
    ),
  );

const infoOf = (run: Runner, bundle: string) =>
  said(run, [
    "/usr/bin/plutil",
    "-convert",
    "json",
    "-o",
    "-",
    join(bundle, "Contents/Info.plist"),
  ]).pipe(Effect.map((text) => decodeWith(InfoPlist, text)));

const entitlementsOf = (run: Runner, app: string) =>
  said(run, [
    "/bin/sh",
    "-c",
    'codesign -d --entitlements - --xml "$1" 2>/dev/null | plutil -convert json -o - -',
    "sh",
    app,
  ]).pipe(Effect.map((text) => decodeWith(Entitlements, text)));

const storeOf = (path: string, bundleId: string, receipt: boolean): InstalledBundle["store"] => {
  if (path.startsWith("/System/")) return "system";
  if (bundleId.endsWith("-setapp") || path.includes("/Setapp/")) return "setapp";
  return receipt ? "appStore" : "direct";
};

const teamOf = (value: string | undefined) => {
  const decoded = Schema.decodeUnknownOption(TeamId)(value);
  return decoded._tag === "Some" ? decoded.value : null;
};

const bundleOf = (run: Runner, app: string) =>
  Effect.gen(function* () {
    const info = yield* infoOf(run, app);
    const id = Schema.decodeUnknownOption(BundleId)(info?.CFBundleIdentifier);
    if (info === null || id._tag === "None") return [];
    const entitlements = yield* entitlementsOf(run, app);
    const receipt = yield* Effect.promise(() => exists(join(app, "Contents/_MASReceipt")));
    const top: InstalledBundle = {
      bundleId: id.value,
      path: AbsolutePath.make(app),
      kind: "app",
      parent: null,
      name:
        info.CFBundleName ??
        app
          .split("/")
          .at(-1)
          ?.replace(/\.app$/, "") ??
        id.value,
      displayName: info.CFBundleDisplayName ?? null,
      executable: info.CFBundleExecutable ?? null,
      teamId: teamOf(entitlements?.["com.apple.developer.team-identifier"]),
      appGroups: (entitlements?.["com.apple.security.application-groups"] ?? []).map((group) =>
        AppGroupId.make(group),
      ),
      store: storeOf(app, id.value, receipt),
      electronName: null,
    };
    const nested = yield* Effect.promise(() => nestedIn(app));
    const inner = yield* Effect.forEach(nested, (path) => nestedOf(run, top, path), {
      concurrency: CONCURRENCY,
    });
    return [top, ...inner.flat()];
  });

const nestedOf = (run: Runner, top: InstalledBundle, path: string) =>
  Effect.map(infoOf(run, path), (info): ReadonlyArray<InstalledBundle> => {
    const id = Schema.decodeUnknownOption(BundleId)(info?.CFBundleIdentifier);
    if (info === null || id._tag === "None") return [];
    return [
      {
        ...top,
        bundleId: id.value,
        path: AbsolutePath.make(path),
        kind: path.endsWith(".app") ? "helper" : "extension",
        parent: top.bundleId,
        name: info.CFBundleName ?? top.name,
        displayName: info.CFBundleDisplayName ?? null,
        executable: info.CFBundleExecutable ?? null,
      },
    ];
  });

export interface AppRoot {
  readonly path: string;
  readonly depth: number;
}

export const readInventory = (run: Runner, roots: ReadonlyArray<AppRoot>, places: PlacesApi) =>
  Effect.gen(function* () {
    const listed = yield* Effect.forEach(roots, ({ path, depth }) =>
      Effect.promise(() => appsUnder(places, path, depth)),
    );
    const apps = [...new Set(listed.flatMap((one) => one ?? []))];
    const bundles = yield* Effect.forEach(apps, (app) => bundleOf(run, app), {
      concurrency: CONCURRENCY,
    });
    return {
      bundles: bundles.flat(),
      complete: listed.every((one) => one !== null),
    } satisfies Inventory;
  });

const METADATA = ".com.apple.containermanagerd.metadata.plist";

const extract = (run: Runner, plist: string, key: string) =>
  said(run, ["/usr/bin/plutil", "-extract", key, "raw", plist]).pipe(
    Effect.map((text) => {
      const trimmed = text?.trim() ?? "";
      return trimmed === "" ? null : trimmed;
    }),
  );

// Whether the plist is there and may be read.
const readable = (plist: string) =>
  Effect.promise(() =>
    access(plist, constants.R_OK).then(
      () => "Readable" as const,
      (cause: unknown) =>
        errorCode(cause) === "ENOENT" ? ("Missing" as const) : ("Unreadable" as const),
    ),
  );

export const containerMetadataOf = (run: Runner, container: AbsolutePath) =>
  Effect.gen(function* () {
    const plist = join(container, METADATA);
    const state = yield* readable(plist);
    if (state !== "Readable") return { _tag: state } satisfies MetadataRead;
    const identifier = yield* extract(run, plist, "MCMMetadataIdentifier");
    if (identifier === null) return { _tag: "Unreadable" } satisfies MetadataRead;
    const info = "MCMMetadataInfo.SandboxProfileDataValidationInfo";
    const bundle = yield* extract(run, plist, `${info}.Parameters.application_bundle`);
    const team = yield* extract(
      run,
      plist,
      `${info}.Entitlements.com\\.apple\\.developer\\.team-identifier`,
    );
    const path = Schema.decodeUnknownOption(AbsolutePath)(bundle);
    const metadata: ContainerMetadata = {
      identifier,
      applicationBundle: path._tag === "Some" ? path.value : null,
      teamId: teamOf(team ?? undefined),
    };
    return { _tag: "Found", metadata } satisfies MetadataRead;
  });

// Needs the Apps service (last used, password), Settings and the Store
// (apps.keep, holds, apps.unused_days).
export const macAppInventory = (run: Runner, home: string, confined = false) =>
  Layer.effect(
    AppInventory,
    Effect.gen(function* () {
      const context = yield* Effect.context<Apps | Settings | Store>();
      const places = yield* Places;
      const inventory = yield* Effect.cached(readInventory(run, appRoots(home, confined), places));
      const launchAgents = yield* Effect.cached(launchAgentsOf(run, home));
      return {
        inventory,
        containerMetadata: (container) => containerMetadataOf(run, container),
        details: (app) => detailsOf(app).pipe(Effect.provideContext(context)),
        launchAgents,
        policy: policyNow.pipe(Effect.provideContext(context)),
      };
    }),
  );
