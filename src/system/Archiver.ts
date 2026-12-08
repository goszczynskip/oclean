// An archive is written to a .partial file and renamed only after it verifies, so a file with the
// final name is always whole.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, relative } from "node:path";
import { Context, Effect, Layer } from "effect";
import { isAtOrUnder } from "../domain/paths.ts";
import { CommandFailed } from "../errors.ts";
import { type AbsolutePath, Bytes, Sha256Hex } from "../domain/primitives.ts";
import { exec, slow } from "./exec.ts";

interface MadeArchive {
  readonly sha256: Sha256Hex;
  readonly bytes: Bytes;
}

type Fx<A> = Effect.Effect<A, CommandFailed>;

export interface ArchiverApi {
  readonly create: (
    repo: AbsolutePath,
    file: AbsolutePath,
    exclude: ReadonlyArray<AbsolutePath>,
  ) => Fx<MadeArchive>;
  // Checks that `file` is a readable archive of a directory named `top` with
  // the expected checksum.
  readonly verify: (file: AbsolutePath, top: string, sha256: Sha256Hex) => Fx<void>;
  readonly extract: (file: AbsolutePath, into: AbsolutePath) => Fx<void>;
  readonly remove: (file: AbsolutePath) => Fx<void>;
}

const io = <A>(command: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new CommandFailed({ command, message: String(cause) }),
  });

const sha256Of = (file: string) =>
  io(`sha256 ${file}`, async () => {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
    return Sha256Hex.make(hash.digest("hex"));
  });

const listsOnly = (file: string, top: string) =>
  exec("tar", ["--zstd", "-tf", file], slow).pipe(
    Effect.flatMap((out) => {
      const names = out.split("\n").filter((name) => name !== "");
      const inside = names.every((name) => isAtOrUnder(name, top));
      return names.length > 0 && inside
        ? Effect.void
        : Effect.fail(
            new CommandFailed({ command: `tar -tf ${file}`, message: `not an archive of ${top}` }),
          );
    }),
  );

const create = (repo: AbsolutePath, file: AbsolutePath, exclude: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const partial = `${file}.partial`;
    const top = basename(repo);
    const excludes = exclude.flatMap((path) => ["--exclude", `${top}/${relative(repo, path)}`]);
    yield* io(`mkdir ${dirname(file)}`, () => mkdir(dirname(file), { recursive: true }));
    yield* exec(
      "tar",
      ["--zstd", "-cf", partial, ...excludes, "-C", dirname(repo), top],
      slow,
    ).pipe(Effect.tapError(() => io(`rm ${partial}`, () => rm(partial, { force: true }))));
    yield* listsOnly(partial, top);
    const sha256 = yield* sha256Of(partial);
    const bytes = yield* io(`stat ${partial}`, () => stat(partial)).pipe(
      Effect.map((info) => Bytes.make(info.size)),
    );
    yield* io(`rename ${partial}`, () => rename(partial, file));
    return { sha256, bytes };
  });

const verify = (file: AbsolutePath, top: string, sha256: Sha256Hex) =>
  Effect.gen(function* () {
    const actual = yield* sha256Of(file);
    if (actual !== sha256) {
      return yield* new CommandFailed({
        command: `sha256 ${file}`,
        message: "the archive changed since it was made",
      });
    }
    return yield* listsOnly(file, top);
  });

export class Archiver extends Context.Service<Archiver, ArchiverApi>()("mac-cleanup/Archiver") {
  static readonly Live = Layer.succeed(Archiver, {
    create,
    verify,
    extract: (file, into) =>
      io(`mkdir ${into}`, () => mkdir(into, { recursive: true })).pipe(
        Effect.andThen(exec("tar", ["--zstd", "-xf", file, "-C", into], slow)),
        Effect.asVoid,
      ),
    remove: (file) => io(`rm ${file}`, () => rm(file, { force: true })),
  });
}
