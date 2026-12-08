// What a config.json section is: its schema, what each of its folder lists names, and the values a
// run uses. Each driver declares its own (engine/drivers/<driver>/section.ts, listed by
// drivers/manifest.ts); configFile.ts builds the file's schema from them. No Node here: the plugin's
// window decodes the file.
import { Schema } from "effect";
import { PathText } from "./paths.ts";

export const Days = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3650 }));
export const Hours = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 720 }));

// A folder name: one path segment, not "." or "..".
export const FolderName = Schema.String.check(
  Schema.isPattern(/^(?!\.{1,2}$)[^/]+$/, { expected: "a folder name such as zig-cache" }),
);

// Each key's description is what README.md's Configuration table says of it (`pnpm docs:gen`).
export const about = (description: string) => ({ description });

// What its driver scans (domain/driverMedia.ts): every section whose driver's choice config.json
// makes (drivers/manifest.ts `chosenIn`) has these two keys. A medium is checked against what the
// driver supports when the file is loaded, a mount's medium when a run reads the mount table.
export const scanFields = {
  media: Schema.optionalKey(
    Schema.Array(Schema.String).annotate(
      about(
        "where its driver scans instead of its defaults: media it supports (Drivers, below), such as `Local`, `Removable`, `Network`, `VmShare`, `FileProvider`",
      ),
    ),
  ),
  mounts: Schema.optionalKey(
    Schema.Array(PathText).annotate(
      about(
        "mount points (or folders) its driver may enter besides, when their medium is one it supports: `/Volumes/Work`, `~/OrbStack`",
      ),
    ),
  ),
};

// A path of the file as the run uses it: `~/` resolved, normalised (config.ts expand).
export type Expand = (text: string) => string;

// The section as the file has it: an optional one may be left out.
type Given<Fields extends Schema.Struct.Fields, Optional extends boolean> = Optional extends true
  ? Schema.Struct<Fields>["Type"] | undefined
  : Schema.Struct<Fields>["Type"];

// The section's `keep`: the owners of one driver never removed (domain/keepList.ts reads and writes
// it; the panel's Ignore adds to it). An entry names one owner the way the file writes it (a
// bundle id, a path with `~`, an owner key), or, for some lists, many (a glob).
export interface KeepList<Section = never> {
  // Whose owners it keeps.
  readonly driver: string;
  // The entry that names the owner with this key; null when no entry can (not an app's bundle id).
  readonly entryOf: (ownerKey: string, home: string) => string | null;
  // The owner key an entry names, as a measurement keys it (`at` resolves `~`).
  readonly ownerKeyOf: (entry: string, at: Expand) => string;
  // Its entries are globs over the owner key (pathPattern.ts protectsAny), not owner keys.
  readonly globs: boolean;
  // The entries as the file has them.
  readonly entries: (section: Section) => ReadonlyArray<string>;
}

export interface ConfigSection<
  Fields extends Schema.Struct.Fields,
  Resolved,
  Optional extends boolean = boolean,
> {
  // Its `keep` list, when its driver's owners can be kept by config.json.
  readonly keep?: KeepList<Given<Fields, Optional>>;
  readonly schema: Schema.Struct<Fields>;
  // Left out, the section means its defaults; else the file must have it.
  readonly optional: Optional;
  readonly about: string;
  // Every list of folders it names, by its key within the section: no two entries of one list may
  // name the same folder (config.ts refusedEntries).
  readonly folders: (
    section: Given<Fields, Optional>,
  ) => Readonly<Record<string, ReadonlyArray<string>>>;
  readonly resolve: (section: Given<Fields, Optional>, at: Expand) => Resolved;
}

export const defineSection = <
  Fields extends Schema.Struct.Fields,
  Resolved,
  Optional extends boolean,
>(
  section: ConfigSection<Fields, Resolved, Optional>,
) => section;
