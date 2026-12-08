// Loaded without the driver (drivers/manifest.ts).
import { Option, Schema } from "effect";
import type { KeepHook } from "../../../domain/keepTarget.ts";
import { BundleId } from "../../../domain/primitives.ts";

const AppFacts = Schema.Struct({ bundleId: BundleId });

export const appKeep: KeepHook = (subject, spec) => {
  if (spec.kind !== "Uninstall") return null;
  return Option.match(Schema.decodeUnknownOption(AppFacts)(spec.facts), {
    onNone: () => null,
    onSome: ({ bundleId }) => ({ _tag: "App", bundleId, path: subject }),
  });
};
