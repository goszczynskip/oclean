// A cask's .metadata JSON names its artifacts (`<Name>.app` among them). A LaunchAgent's program is
// provably missing only when it is an absolute path off /Volumes whose nearest existing folder may
// be searched.
import { constants } from "node:fs";
import { access, lstat, readdir, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Effect, Schema } from "effect";
import { AbsolutePath, type BundleId } from "../../domain/primitives.ts";
import { appHolds } from "../../domain/records.ts";
import { nowSeconds } from "../../system/clock.ts";
import { Store } from "../../store/Store.ts";
import { Apps } from "../../system/Apps.ts";
import { Settings } from "../../system/Settings.ts";
import type {
  AppDetails,
  AppPolicy,
  InstalledBundle,
  LaunchAgent,
} from "../drivers/appFootprint/inventory.ts";
import type { Runner } from "./guardProbes.ts";

const CASKROOMS = ["/opt/homebrew/Caskroom", "/usr/local/Caskroom"];
const READ_MS = 10_000;

const namesIn = (dir: string) => readdir(dir).catch((): Array<string> => []);

// The JSON files of a cask's metadata: .metadata/<version>/<stamp>/Casks/*.json.
const caskFiles = async (cask: string) => {
  const files: Array<string> = [];
  for (const version of await namesIn(join(cask, ".metadata"))) {
    for (const stamp of await namesIn(join(cask, ".metadata", version))) {
      const dir = join(cask, ".metadata", version, stamp, "Casks");
      const names = await namesIn(dir);
      files.push(...names.filter((name) => name.endsWith(".json")).map((name) => join(dir, name)));
    }
  }
  return files;
};

const mentions = async (file: string, appFile: string) => {
  const text = await readFile(file, "utf8").catch(() => "");
  return text.includes(JSON.stringify(appFile));
};

// The cask whose metadata names the app's bundle; null when none does.
const caskNaming = async (root: string, appFile: string) => {
  for (const cask of await namesIn(root)) {
    const files = await caskFiles(join(root, cask));
    for (const file of files) if (await mentions(file, appFile)) return cask;
  }
  return null;
};

export const caskOf = async (appPath: string, roots: ReadonlyArray<string> = CASKROOMS) => {
  for (const root of roots) {
    const cask = await caskNaming(root, basename(appPath));
    if (cask !== null) return cask;
  }
  return null;
};

export const detailsOf = (app: InstalledBundle) =>
  Effect.gen(function* () {
    const apps = yield* Apps;
    return {
      lastUsed: yield* apps.lastUsed(app.path),
      needsPassword: yield* apps.needsPassword(app.path),
      cask: yield* Effect.promise(() => caskOf(app.path)),
    } satisfies AppDetails;
  });

const AgentPlist = Schema.fromJsonString(
  Schema.Struct({
    Label: Schema.String,
    Program: Schema.optionalKey(Schema.String),
    ProgramArguments: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
);

const errorCode = (cause: unknown) =>
  typeof cause === "object" && cause !== null && "code" in cause ? String(cause.code) : "unknown";

// Missing for sure: absolute, off /Volumes, not there, and its nearest
// existing folder may be searched (so not there is not "may not look").
export const provablyMissing = async (program: string | null): Promise<boolean> => {
  if (program === null || !program.startsWith("/") || program.startsWith("/Volumes/")) return false;
  try {
    await lstat(program);
    return false;
  } catch (cause) {
    if (errorCode(cause) !== "ENOENT") return false;
  }
  let at = dirname(program);
  while (at !== "/") {
    const found = await lstat(at).then(
      () => true,
      () => false,
    );
    if (found) break;
    at = dirname(at);
  }
  return access(at, constants.X_OK).then(
    () => true,
    () => false,
  );
};

const agentOf = (run: Runner, plist: string) =>
  Effect.gen(function* () {
    const outcome = yield* run(["/usr/bin/plutil", "-convert", "json", "-o", "-", plist], READ_MS);
    if (outcome._tag !== "Exited" || outcome.code !== 0) return [];
    const decoded = Schema.decodeUnknownOption(AgentPlist)(outcome.stdout);
    if (decoded._tag === "None") return [];
    const said = decoded.value.Program ?? decoded.value.ProgramArguments?.[0] ?? null;
    const program = Schema.decodeUnknownOption(AbsolutePath)(said);
    const path = program._tag === "Some" ? program.value : null;
    const agent: LaunchAgent = {
      plist: AbsolutePath.make(plist),
      label: decoded.value.Label,
      program: path,
      programMissing: yield* Effect.promise(() => provablyMissing(path)),
    };
    return [agent];
  });

export const launchAgentsOf = (run: Runner, home: string) =>
  Effect.gen(function* () {
    const dir = join(home, "Library/LaunchAgents");
    const names = yield* Effect.promise(() => namesIn(dir));
    const plists = names.filter((name) => name.endsWith(".plist")).map((name) => join(dir, name));
    const agents = yield* Effect.forEach(plists, (plist) => agentOf(run, plist), {
      concurrency: 8,
    });
    return agents.flat();
  });

// apps.keep and the active app holds, as config.json and the store say now.
export const policyNow = Effect.gen(function* () {
  const { config } = yield* Settings;
  const holds = yield* (yield* Store)
    .activeHolds(yield* nowSeconds)
    .pipe(Effect.orElseSucceed(() => []));
  const held: ReadonlyArray<BundleId> = appHolds(holds).map((hold) => hold.bundleId);
  return {
    keep: config.apps.keep,
    held,
    unusedFor: config.apps.unusedAge,
  } satisfies AppPolicy;
});
