// The one in use is named by $TOOLCHAINS (bundle id or an alias from its Info.plist), or holds the
// swift `xcrun --find swift` runs (through a symlink such as swift-latest.xctoolchain too); when
// xcrun does not answer, none is offered. The toolchain chosen in Xcode's menu cannot be read from
// outside Xcode, so each action also waits for Xcode to quit.
import { Effect, Option, Schema } from "effect";
import { isStrictlyUnder } from "../../../domain/paths.ts";
import type { AbsolutePath } from "../../../domain/primitives.ts";
import { Host } from "../../host.ts";
import { pathOf } from "../../walker.ts";
import { under } from "../shared/claims.ts";
import { realOf } from "../shared/probes.ts";

export interface Toolchain {
  readonly path: AbsolutePath;
  // Where it leads: itself, unless it is a symlink to another toolchain.
  readonly real: AbsolutePath;
  readonly names: ReadonlyArray<string>;
}

// What says which toolchain is in use; null when xcrun did not answer.
interface ToolchainUse {
  readonly toolchains: ReadonlyArray<string>;
  readonly swift: AbsolutePath | null;
}

export const inUse = (toolchain: Toolchain, use: ToolchainUse): boolean =>
  toolchain.names.some((name) => use.toolchains.includes(name)) ||
  (use.swift !== null &&
    [toolchain.path, toolchain.real].some((root) => isStrictlyUnder(use.swift ?? "", root)));

// The folders in use, symlinks followed: a link in use keeps its target.
export const toolchainsInUse = (
  toolchains: ReadonlyArray<Toolchain>,
  use: ToolchainUse,
): ReadonlySet<AbsolutePath> =>
  new Set(toolchains.flatMap((one) => (inUse(one, use) ? [one.path, one.real] : [])));

const ToolchainInfo = Schema.fromJsonString(
  Schema.Struct({
    CFBundleIdentifier: Schema.optionalKey(Schema.String),
    Aliases: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
);

// The names a toolchain answers to in $TOOLCHAINS: its bundle id and aliases.
const namesOf = (path: AbsolutePath) =>
  Effect.gen(function* () {
    const said = yield* (yield* Host)
      .run(["plutil", "-convert", "json", "-o", "-", under(path, "Info.plist")])
      .pipe(Effect.option);
    if (Option.isNone(said)) return [];
    const info = yield* Schema.decodeEffect(ToolchainInfo)(said.value).pipe(Effect.option);
    if (Option.isNone(info)) return [];
    const id = info.value.CFBundleIdentifier;
    return [...(id === undefined ? [] : [id]), ...(info.value.Aliases ?? [])];
  });

export const listToolchains = (root: AbsolutePath) =>
  Effect.gen(function* () {
    const names = (yield* (yield* Host).list(root)).filter((name) => name.endsWith(".xctoolchain"));
    return yield* Effect.forEach(names, (name) =>
      Effect.gen(function* () {
        const path = under(root, name);
        return { path, real: yield* realOf(path), names: yield* namesOf(path) } satisfies Toolchain;
      }),
    );
  });

export const toolchainUse = Effect.gen(function* () {
  const host = yield* Host;
  const toolchains = (host.env("TOOLCHAINS") ?? "").split(/[\s,]+/).filter((one) => one !== "");
  const found = yield* host.run(["xcrun", "--find", "swift"]).pipe(Effect.option);
  const said = Option.flatMap(found, (text) => pathOf(text.trim()));
  if (Option.isNone(said)) return null;
  const swift = yield* realOf(said.value);
  return { toolchains, swift } satisfies ToolchainUse;
});
