// Removing files here behind the app's back breaks it (Messages' database references its
// attachments; Photos' library is a database), so nothing is proposed to run.
import { dirname } from "node:path";
import { Effect, Option } from "effect";
import { AbsolutePath } from "../../../domain/primitives.ts";
import type { Claim, OwnerRef } from "../../claim.ts";
import type { SurveyContext } from "../../driver.ts";
import { Host } from "../../host.ts";
import { DriverId, OwnerKey } from "../../ids.ts";
import type { Risk } from "../../action.ts";
import { expandPattern } from "../shared/probes.ts";
import { type Held, notice } from "../shared/proposals.ts";
import { pathOf } from "../../walker.ts";

const ID = DriverId.make("appleData");
const STORAGE = "x-apple.systempreferences:com.apple.settings.Storage";

interface Place {
  readonly key: string;
  readonly label: string;
  // A pattern with ~ (globs allowed), or an absolute path.
  readonly at: string;
  readonly hint: string;
  readonly open: string;
  readonly risk?: Risk;
}

const places: ReadonlyArray<Place> = [
  {
    key: "messages",
    label: "Messages",
    at: "~/Library/Messages",
    hint: "Messages → Settings → General → Keep messages: 1 year or 30 days; Storage settings list its large attachments.",
    open: "/System/Applications/Messages.app",
  },
  {
    key: "mail",
    label: "Mail",
    at: "~/Library/Mail",
    hint: "Mail → Settings → Accounts → Download attachments: Recent or None; Mailbox → Erase Deleted Items.",
    open: "/System/Applications/Mail.app",
  },
  {
    key: "photos",
    label: "Photos",
    at: "~/Pictures/*.photoslibrary",
    hint: "Photos → Settings → iCloud → Optimize Mac Storage keeps full-size originals in iCloud only.",
    open: "/System/Applications/Photos.app",
  },
  {
    key: "deviceBackups",
    label: "iPhone and iPad backups",
    at: "~/Library/Application Support/MobileSync/Backup",
    hint: "Finder → your device → Manage Backups… removes backups you no longer need.",
    open: "/System/Library/CoreServices/Finder.app",
  },
  {
    key: "spotlight",
    label: "Spotlight index",
    at: "~/Library/Metadata/CoreSpotlight",
    hint: "System Settings → Spotlight: leave out folders you never search (build output, dependencies) and the index shrinks.",
    open: "x-apple.systempreferences:com.apple.Spotlight-Settings.extension",
  },
  {
    key: "trash",
    label: "Trash",
    at: "~/.Trash",
    hint: "Empty the Trash in Finder (it cannot be undone), or let Finder remove items after 30 days.",
    open: "/System/Library/CoreServices/Finder.app",
    risk: "High",
  },
  {
    key: "virtualMemory",
    label: "Swap and sleep image",
    at: "/private/var/vm",
    hint: "Swap and the sleep image: macOS sizes them itself; restarting gives swap back.",
    open: STORAGE,
  },
];

const ownerOf = (key: string, label: string): OwnerRef => ({
  driver: ID,
  key: OwnerKey.make(key),
  label,
});

const claim = (path: AbsolutePath, place: { key: string; label: string }): Claim => ({
  path,
  owner: ownerOf(place.key, place.label),
  strength: "Exact",
  evidence: [{ _tag: "Name", name: place.label, source: "macOS's own layout" }],
  facet: "Data",
  boundary: null,
});

// The user's own folder in /private/var/folders (getconf names its T/).
export const userBucket = (said: string): AbsolutePath | null => {
  const temp = said.trim().replace(/\/+$/, "");
  const real = temp.startsWith("/var/") ? `/private${temp}` : temp;
  return Option.getOrNull(pathOf(dirname(real)));
};

const bucketClaim = Effect.gen(function* () {
  const said = yield* (yield* Host).run(["getconf", "DARWIN_USER_TEMP_DIR"]).pipe(Effect.option);
  const bucket = Option.isSome(said) ? userBucket(said.value) : null;
  return bucket === null ? [] : [claim(bucket, { key: "userTemp", label: "Temporary files" })];
});

const placeClaim = (place: Place, home: AbsolutePath) =>
  Effect.gen(function* () {
    const paths = yield* expandPattern(place.at, home);
    return paths.map((path) => claim(path, place));
  });

export const placeClaims = (context: SurveyContext) =>
  Effect.gen(function* () {
    const found = yield* Effect.forEach(places, (place) => placeClaim(place, context.home));
    return [...found.flat(), ...(yield* bucketClaim)];
  });

// `tmutil listlocalsnapshots /`: one line per snapshot after a header.
export const snapshotCount = (said: string) =>
  said.split("\n").filter((line) => line.trim().startsWith("com.apple.")).length;

const snapshots = (owner: OwnerRef, target: AbsolutePath) =>
  Effect.gen(function* () {
    const said = yield* (yield* Host)
      .run(["tmutil", "listlocalsnapshots", "/"])
      .pipe(Effect.option);
    const count = Option.isSome(said) ? snapshotCount(said.value) : 0;
    if (count === 0) return [];
    return [
      notice({
        owner,
        target,
        detail: "snapshots",
        risk: "Medium",
        hint: `${count} local Time Machine snapshot(s): macOS removes them after 24 hours or when space runs low; deleting them now needs an administrator (tmutil deletelocalsnapshots).`,
        open: "x-apple.systempreferences:com.apple.Time-Machine-Settings.extension",
        guards: [{ _tag: "AdminRequired", reason: "tmutil deletes local snapshots only as root" }],
        facts: { snapshots: count },
      }),
    ];
  });

export const proposePlace = (one: Held) =>
  Effect.gen(function* () {
    const key = one.claim.owner.key;
    const place = places.find((each) => each.key === key);
    const hint =
      place?.hint ?? "Apps' temporary files and caches: macOS empties T/ when it restarts.";
    const pointed = notice({
      owner: one.claim.owner,
      target: one.claim.path,
      hint,
      open: place?.open ?? one.claim.path,
      risk: place?.risk ?? "Low",
    });
    const extra = key === "virtualMemory" ? yield* snapshots(one.claim.owner, one.claim.path) : [];
    return [pointed, ...extra];
  });
