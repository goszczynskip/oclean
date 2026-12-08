// Where this run's paths are (domain/medium.ts), from the mount table read once, and the one way
// every walk reads folders: the walker (du's splits, fingerprints), Disk (finding repositories,
// discover's folders), Host (what drivers list, stat and read, the newest change below a path), the
// guard probes and the app inventory. Owner report 2026-12-08: one folder of OrbStack's NFS share
// (~/OrbStack) timed out and the whole measurement failed with "ETIMEDOUT: connection timed out,
// readdir", naming no path. Since:
// - Law M3: a folder no active driver scans (by its medium or a mount it named: domain/scan.ts) is
//   never read (decided from the table, without a call into the mount) and is noted once with why
//   and what to add to config.json for it to be;
// - Law M5: a walk run for a driver (`Walking`: the engine says whose call it is) goes into a
//   folder only where that driver scans; one run for nobody in particular, where any does;
// - Law F1: no call fails, and none hangs: each has its medium's time limit (CALL_LIMIT_MS); a
//   folder that cannot be read is noted with its path and error code and the walk goes on; after a
//   time-out nothing more on that mount is asked;
// - Law F2: what is noted names its path; nothing a call throws escapes.
// Each note is written to the diagnostics once (`skipped`); the measurement lists them.
import { join } from "node:path";
import { Context, Effect, Layer } from "effect";
import {
  CALL_LIMIT_MS,
  MEDIA,
  type Medium,
  type MediumAt,
  mediumOf,
  type MountEntry,
  mountsInside,
  type MountTable,
  placeLine,
  type SkippedPlace,
} from "../domain/medium.ts";
import { covers, notScannedReason, rootRefusal, type Scan } from "../domain/scan.ts";
import { isAtOrUnder, tilde } from "../domain/paths.ts";
import { AbsolutePath } from "../domain/primitives.ts";
import { record } from "./telemetry/diagnostics.ts";
import {
  type DirEntry,
  type FileStat,
  type FolderPort,
  nodePort,
  TIME_LIMIT,
  within,
} from "./mountTable.ts";

export type { DirEntry, FileStat, FolderPort } from "./mountTable.ts";

// A call that gave nothing, and why: an errno (ENOENT, EACCES, EIO, ETIMEDOUT), or NOT_WALKED for a
// medium no walk goes into.
export interface Failed {
  readonly failed: string;
}

export const NOT_WALKED = "NOT_WALKED";

export const failed = (value: unknown): value is Failed =>
  typeof value === "object" && value !== null && "failed" in value;

export interface PlacesApi {
  readonly home: AbsolutePath;
  // What each active driver scans: the only places walked.
  readonly scans: ReadonlyArray<Scan>;
  // What the driver scans this run; null for one not active.
  readonly scanOf: (driver: string) => Scan | null;
  // The same places, with `enters` saying where this driver's walks go (null: anyone's).
  readonly as: (driver: string | null) => PlacesApi;
  // The path's medium by the table this run read.
  readonly mediumOf: (path: string) => MediumAt;
  // By the mount table as it is now (a step acting, which must find what it was planned on).
  readonly mediumNow: (path: string) => Effect.Effect<MediumAt>;
  // Whether a walk may go into `path`: some active driver scans it (the driver of `as`, when given).
  // A place no driver scans is noted once. (One that stopped answering is entered, and every call
  // there fails at once.)
  readonly enters: (path: string) => boolean;
  // The mount points strictly inside `root` (on another mount than root's) a walk staying on
  // root's file system must go around.
  readonly mountsInside: (root: string) => ReadonlyArray<MountEntry>;
  // A root the owner named for a driver (config.json `key`) on a place the driver does not scan:
  // why it is not scanned (noted once); null when it is.
  readonly refuseRoot: (path: string, driver: string, key: string) => string | null;
  readonly tryList: (dir: string) => Promise<ReadonlyArray<DirEntry> | Failed>;
  readonly tryStat: (path: string) => Promise<FileStat | Failed>;
  // The same, with nothing for a failure (noted as above).
  readonly list: (dir: string) => Promise<ReadonlyArray<DirEntry> | null>;
  readonly stat: (path: string) => Promise<FileStat | null>;
  readonly realPath: (path: string) => Promise<string | null>;
  readonly readText: (path: string) => Promise<string | null>;
  // Every place not scanned so far (a medium no driver works on, a folder or mount that did not
  // answer, a root refused), each once. What was noted and not yet written to the diagnostics,
  // these and the folders that could not be read, is written now.
  readonly skipped: Effect.Effect<ReadonlyArray<SkippedPlace>>;
  // The folders that could not be read so far (EACCES, EPERM, EIO…), each once: diagnostics only.
  readonly unread: Effect.Effect<ReadonlyArray<SkippedPlace>>;
}

const codeOf = (cause: unknown) =>
  typeof cause === "object" && cause !== null && "code" in cause ? String(cause.code) : "EUNKNOWN";

// Not there (any more): nothing to measure, nothing to note.
const ABSENT = new Set(["ENOENT", "ENOTDIR"]);

// The driver of the scan every driver without one of its own takes.
const ANYONE = "*";

const UNREAD_TABLE = "was not scanned: the mount table could not be read";

export const EMPTY_TABLE: MountTable = {
  mounts: [],
  firmlinks: [],
  aliases: new Map(),
  fileProviders: [],
  fileProviderParents: [],
};

export interface PlacesOptions {
  readonly home: AbsolutePath;
  // What each active driver scans (domain/driverMedia.ts scansOf).
  readonly scans: ReadonlyArray<Scan>;
  // How long a call may take on each medium; CALL_LIMIT_MS's by default.
  readonly limits?: Readonly<Record<Medium, number>>;
}

const orNull = <A>(found: A | Failed) => (failed(found) ? null : found);

const sorted = (from: ReadonlyMap<string, SkippedPlace>) =>
  [...from.values()].toSorted((a, b) => a.path.localeCompare(b.path));

// What a run noted, each once (nothing inside a place already noted): the places it did not scan,
// which the measurement lists, and the folders it could not read (a permission macOS keeps, a
// file gone bad), which only the diagnostics keep: macOS's own folders give dozens.
const notebook = (home: AbsolutePath) => {
  const places = new Map<string, SkippedPlace>();
  const unread = new Map<string, SkippedPlace>();
  const written = new Set<string>();
  const noted = (path: string) =>
    [...places.keys(), ...unread.keys()].some((one) => isAtOrUnder(path, one));
  const add = (into: Map<string, SkippedPlace>) => (path: string, reason: string) => {
    if (!noted(path)) into.set(path, { path: AbsolutePath.make(path), reason });
  };
  const write = Effect.forEach(
    [...sorted(places), ...sorted(unread)].filter((one) => !written.has(one.path)),
    (one) => {
      written.add(one.path);
      return record({
        severity: "Warn",
        message: placeLine(one, home),
        attributes: { path: one.path, reason: one.reason },
      });
    },
  );
  return {
    note: add(places),
    unreadable: add(unread),
    skipped: Effect.suspend(() => write).pipe(Effect.map(() => sorted(places))),
    unread: Effect.suspend(() => write).pipe(Effect.map(() => sorted(unread))),
  };
};

type Notebook = ReturnType<typeof notebook>;

// What a call that failed leaves: a folder that does not answer (its time ran out, or the system's
// did: a dead network mount) is not asked again, nor anything inside it, nor anything on its mount
// when it is a mount of its own; any other failure but absence is noted with its path and code.
const failure = (
  book: Notebook,
  dead: Set<string>,
  where: { readonly path: string; readonly mount: string; readonly limit: number },
  cause: unknown,
): Failed => {
  const code = codeOf(cause);
  if (code === TIME_LIMIT || code === "ETIMEDOUT") {
    dead.add(where.mount);
    const late = code === TIME_LIMIT ? ` within ${where.limit / 1000} s` : "";
    book.note(where.mount, `did not answer${late} (ETIMEDOUT): not scanned`);
    return { failed: "ETIMEDOUT" };
  }
  if (!ABSENT.has(code)) book.unreadable(where.path, `could not be read (${code})`);
  return { failed: code };
};

// A driver's own scan, else the one of `*` (every driver's without its own: tests, previews).
const scanFinder =
  (scans: ReadonlyArray<Scan>) =>
  (driver: string): Scan | null => {
    const own = scans.find((scan) => scan.driver === driver);
    if (own !== undefined) return own;
    const anyone = scans.find((scan) => scan.driver === ANYONE);
    return anyone === undefined ? null : { ...anyone, driver, label: driver };
  };

// The places of a run over `port`, from the table it read.
export const placesOver = (
  port: FolderPort,
  table: MountTable,
  options: PlacesOptions,
): PlacesApi => {
  const { home, scans } = options;
  const limits = options.limits ?? CALL_LIMIT_MS;
  const book = notebook(home);
  const dead = new Set<string>();
  const homeMount = mediumOf(table, home).mount;
  const where = (path: string) => mediumOf(table, path);
  const scanOf = scanFinder(scans);

  const enters = (path: string) => {
    if (scans.some((scan) => covers(scan, where, path))) return true;
    const at = where(path);
    if (at.place === null) book.note("/", UNREAD_TABLE);
    else book.note(at.place, notScannedReason(at, scans, home));
    return false;
  };

  // Where the driver's walks go: what it scans (nothing, for a driver not active), nothing noted
  // unless no driver scans it.
  const entersFor = (driver: string | null) => {
    if (driver === null) return enters;
    const scan = scanOf(driver);
    return (path: string) => {
      if (scan !== null && covers(scan, where, path)) return true;
      // Noted only when no driver scans it either.
      enters(path);
      return false;
    };
  };

  const call = async <A>(path: string, run: () => Promise<A>): Promise<A | Failed> => {
    if (!enters(path)) return { failed: NOT_WALKED };
    // What did not answer before is not asked again: it cannot tell.
    if ([...dead].some((one) => isAtOrUnder(path, one))) return { failed: "ETIMEDOUT" };
    const at = mediumOf(table, path);
    const limit = limits[at.medium];
    // A folder on the home's own disk is given up alone; on another mount, the mount.
    const mount = at.mount === null || at.mount === homeMount ? path : at.mount;
    return within(run, limit).catch((cause: unknown) =>
      failure(book, dead, { path, mount, limit }, cause),
    );
  };

  const tryList = (dir: string) => call(dir, () => port.list(dir));
  const tryStat = (path: string) => call(path, () => port.stat(path));

  const shared: Omit<PlacesApi, "as" | "enters"> = {
    home,
    scans,
    scanOf,
    mediumOf: where,
    mediumNow: (path) =>
      Effect.promise(() =>
        port.table().then(
          (now) => mediumOf(now, path),
          () => mediumOf(EMPTY_TABLE, path),
        ),
      ),
    mountsInside: (root) => mountsInside(table, root),
    refuseRoot: (path, driver, key) => {
      const scan = scanOf(driver);
      const why =
        scan === null
          ? `is not scanned: ${driver} is not active`
          : rootRefusal(scan, where, path, home);
      if (why === null) return null;
      const reason = `(${key}) ${why}`;
      book.note(path, reason);
      return `${tilde(path, home)} ${reason}`;
    },
    tryList,
    tryStat,
    list: (dir) => tryList(dir).then(orNull),
    stat: (path) => tryStat(path).then(orNull),
    realPath: (path) => call(path, () => port.realPath(path)).then(orNull),
    readText: (path) => call(path, () => port.readText(path)).then(orNull),
    skipped: book.skipped,
    unread: book.unread,
  };
  const as = (driver: string | null): PlacesApi => ({ ...shared, as, enters: entersFor(driver) });
  return as(null);
};

// One local disk holding everything, File Provider keeping iCloud Drive's folder, CloudStorage's
// and `kept` (Desktop and Documents when iCloud keeps them), every medium walked: for tests and
// previews.
export const localTable = (home: string, kept: ReadonlyArray<AbsolutePath> = []): MountTable => ({
  ...EMPTY_TABLE,
  mounts: [{ device: "local", path: AbsolutePath.make("/"), fsType: "apfs", flags: ["local"] }],
  fileProviders: [
    { path: AbsolutePath.make(join(home, "Library/Mobile Documents")), label: "iCloud Drive" },
    ...kept.map((path) => ({ path, label: "iCloud Drive" })),
  ],
  fileProviderParents: [AbsolutePath.make(join(home, "Library/CloudStorage"))],
});

// What every driver scans when nobody says: every medium, for tests and previews.
export const everywhere: Scan = {
  driver: ANYONE,
  label: "every driver",
  key: null,
  supports: MEDIA,
  media: MEDIA,
  mounts: [],
};

export const localPlaces = (
  home: AbsolutePath,
  table: MountTable = localTable(home),
  scans: ReadonlyArray<Scan> = [everywhere],
) => placesOver(nodePort(home), table, { home, scans });

// Whose call this is (engine/engine.ts, run/step.ts): its walks go only where that driver scans.
export const Walking = Context.Reference<string | null>("mac-cleanup/Walking", {
  defaultValue: () => null,
});

// The effect run as the driver's call.
export const walkingAs =
  (driver: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, Walking, driver);

// The places as the current call's driver walks them.
export const walkingPlaces = (places: PlacesApi) => Walking.useSync((driver) => places.as(driver));

export class Places extends Context.Service<Places, PlacesApi>()("mac-cleanup/Places") {
  // This run's places: the mount table is read once, here.
  static readonly over = (port: FolderPort, options: PlacesOptions) =>
    Layer.effect(
      Places,
      Effect.promise(() => port.table().catch(() => EMPTY_TABLE)).pipe(
        Effect.map((table) => placesOver(port, table, options)),
      ),
    );

  static readonly live = (options: PlacesOptions) => Places.over(nodePort(options.home), options);

  // Everything on one local disk (localTable), or on the table given.
  static readonly local = (home: AbsolutePath, table: MountTable = localTable(home)) =>
    Layer.succeed(Places, localPlaces(home, table));
}
