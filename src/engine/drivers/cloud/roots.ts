// ~/Desktop and ~/Documents are cloud folders when iCloud keeps them (CloudDocs links to them:
// "Desktop & Documents Folders" is on). Legacy Dropbox folders are listed in ~/.dropbox/info.json.
// Google Drive's local cache (DriveFS) is the app's own, not Sealed.
import { join } from "node:path";
import { Effect, Option, Schema } from "effect";
import { AbsolutePath } from "../../../domain/primitives.ts";
import type { Claim, OwnerRef } from "../../claim.ts";
import type { SurveyContext } from "../../driver.ts";
import { Host } from "../../host.ts";
import { DriverId, OwnerKey } from "../../ids.ts";
import { linkTarget } from "../shared/probes.ts";
import { type Provider, providerOf } from "./providers.ts";

const ID = DriverId.make("cloud");
export const ICLOUD: Provider = { key: "icloud", label: "iCloud Drive" };
const DROPBOX: Provider = { key: "dropbox", label: "Dropbox" };
const GOOGLE: Provider = { key: "googleDrive", label: "Google Drive" };

export const ownerOf = (provider: Provider): OwnerRef => ({
  driver: ID,
  key: OwnerKey.make(provider.key),
  label: provider.label,
});

export const sealed = (path: AbsolutePath, provider: Provider, facet: string): Claim => ({
  path,
  owner: ownerOf(provider),
  strength: "Exact",
  evidence: [{ _tag: "CloudRoot", provider: provider.label }],
  facet,
  boundary: "Sealed",
});

const under = (root: string, name: string) => AbsolutePath.make(join(root, name));

const fileProviders = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const storage = under(home, "Library/CloudStorage");
    return (yield* (yield* Host).list(storage)).flatMap((name) => {
      const provider = providerOf(name);
      return provider === null ? [] : [sealed(under(storage, name), provider, "Files")];
    });
  });

// iCloud's roots, its Drive's top-level items, and Desktop & Documents when
// CloudDocs links to them.
const icloud = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const mobile = under(home, "Library/Mobile Documents");
    if (!(yield* host.exists(mobile))) return [];
    const drive = under(mobile, "com~apple~CloudDocs");
    const names = (yield* host.list(drive)).filter((name) => !name.startsWith("."));
    const linked = yield* Effect.forEach(["Desktop", "Documents"], (name) =>
      linkTarget(under(drive, name)).pipe(
        Effect.map((target) => (target === under(home, name) ? [target] : [])),
      ),
    );
    // Drive's Desktop and Documents are links to the home folder's: sealed
    // there, never an item of the Drive (nor evicted as one).
    const items = names.filter(
      (name) => !linked.flat().some((target) => target === under(home, name)),
    );
    return [
      sealed(mobile, ICLOUD, "App data"),
      sealed(drive, ICLOUD, "Files"),
      ...items.map((name) => sealed(under(drive, name), ICLOUD, "Item")),
      ...linked.flat().map((path) => sealed(path, ICLOUD, "Desktop & Documents")),
    ];
  });

// ~/.dropbox/info.json: {"personal": {"path": …}, "business": {"path": …}}.
const DropboxInfo = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Struct({ path: Schema.String })),
);

export const dropboxFolders = (said: string): ReadonlyArray<AbsolutePath> => {
  const info = Schema.decodeOption(DropboxInfo)(said);
  if (Option.isNone(info)) return [];
  return Object.values(info.value).flatMap((account) =>
    account.path.startsWith("/") && !account.path.includes("/Library/CloudStorage/")
      ? [AbsolutePath.make(account.path)]
      : [],
  );
};

const legacyDropbox = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const said = yield* host.readText(under(home, ".dropbox/info.json"));
    const folders = said === null ? [] : dropboxFolders(said);
    const there = yield* Effect.filter(folders, (path) => host.exists(path));
    return there.map((path) => sealed(path, DROPBOX, "Files"));
  });

const driveCache = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const path = under(home, "Library/Application Support/Google/DriveFS");
    if (!(yield* (yield* Host).exists(path))) return [];
    return [{ ...sealed(path, GOOGLE, "Cache"), boundary: null } satisfies Claim];
  });

export const cloudClaims = (context: SurveyContext) =>
  Effect.gen(function* () {
    return [
      ...(yield* fileProviders(context.home)),
      ...(yield* icloud(context.home)),
      ...(yield* legacyDropbox(context.home)),
      ...(yield* driveCache(context.home)),
    ];
  });
