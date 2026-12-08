// Loaded without the driver (drivers/manifest.ts).
import { Option, Schema } from "effect";
import type { KeepHook } from "../../../domain/keepTarget.ts";
import { AbsolutePath } from "../../../domain/primitives.ts";

const RepoFacts = Schema.Struct({ repo: AbsolutePath });

export const archiveKeep: KeepHook = (_subject, spec) =>
  Option.match(Schema.decodeUnknownOption(RepoFacts)(spec.facts), {
    onNone: () => null,
    onSome: (found) => ({ _tag: "Repo", path: found.repo }),
  });
