// The .icns the Info.plist names (CFBundleIconFile, else CFBundleIconName + .icns), converted with
// `sips`. Some apps keep their icon only in an asset catalog: null. Cached by bundle path and last
// change; a bundle with no icon is remembered too.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import type { AbsolutePath } from "../domain/primitives.ts";
import { CommandFailed } from "../errors.ts";
import { exec } from "./exec.ts";

const InfoPlist = Schema.fromJsonString(
  Schema.Struct({
    CFBundleIconFile: Schema.optionalKey(Schema.String),
    CFBundleIconName: Schema.optionalKey(Schema.String),
  }),
);

const exists = (path: string) =>
  Effect.promise(() =>
    stat(path).then(
      () => true,
      () => false,
    ),
  );

const icnsOf = (app: AbsolutePath, name: string | undefined) =>
  name === undefined || name === ""
    ? null
    : join(app, "Contents/Resources", name.endsWith(".icns") ? name : `${name}.icns`);

// The first named .icns that is there.
const iconFile = (app: AbsolutePath) =>
  exec("plutil", ["-convert", "json", "-o", "-", join(app, "Contents/Info.plist")]).pipe(
    Effect.flatMap((json) => Schema.decodeEffect(InfoPlist)(json)),
    Effect.flatMap((info) =>
      Effect.findFirst(
        [icnsOf(app, info.CFBundleIconFile), icnsOf(app, info.CFBundleIconName)].filter(
          (one) => one !== null,
        ),
        exists,
      ),
    ),
    Effect.map((found) => (found._tag === "Some" ? found.value : null)),
  );

const tempDir = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "mac-cleanup-icon-"))),
  (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
);

const toPng = (icns: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const out = join(yield* tempDir, "icon.png");
      yield* exec("sips", ["-s", "format", "png", "-Z", "64", icns, "--out", out]);
      return yield* Effect.tryPromise({
        try: () => readFile(out),
        catch: (cause) => new CommandFailed({ command: `read ${out}`, message: String(cause) }),
      });
    }),
  );

export const appIcon = (app: AbsolutePath): Effect.Effect<string | null> =>
  iconFile(app).pipe(
    Effect.flatMap((icns) =>
      icns === null
        ? Effect.succeed(null)
        : toPng(icns).pipe(Effect.map((png) => png.toString("base64"))),
    ),
    Effect.orElseSucceed(() => null),
  );

// What a bundle's cached answer is: a PNG, or none.
const NONE = "none";

const cacheFile = (folder: string, app: AbsolutePath, changed: number) =>
  join(folder, `${createHash("sha256").update(app).digest("hex")}-${Math.floor(changed)}.txt`);

const readCached = (file: string) =>
  Effect.promise(() => readFile(file, "utf8").catch(() => null)).pipe(
    Effect.map((text) => (text === null ? undefined : text === NONE ? null : text)),
  );

const writeCached = (folder: string, file: string, png: string | null) =>
  Effect.promise(async () => {
    await mkdir(folder, { recursive: true });
    await writeFile(file, png ?? NONE);
  }).pipe(Effect.ignore);

// The icon, from the cache in `folder` when the bundle has not changed since.
export const cachedAppIcon = (folder: string, app: AbsolutePath) =>
  Effect.gen(function* () {
    const found = yield* Effect.promise(() => stat(app).catch(() => null));
    if (found === null) return null;
    const file = cacheFile(folder, app, found.mtimeMs);
    const cached = yield* readCached(file);
    if (cached !== undefined) return cached;
    const png = yield* appIcon(app);
    yield* writeCached(folder, file, png);
    return png;
  });
