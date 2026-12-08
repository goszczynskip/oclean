// Apple's du counts a dataless file's local blocks (about none), so the walker's size is local
// bytes. `du -A` (apparent size) does not materialize either: it sets
// vfs.nspace.prevent_materialization and skips dataless folders (TN3150), so the cloud-only figure
// is a lower bound. Never open(), read() or stat() inside a dataless folder: that downloads it.
import { Effect, Option } from "effect";
import type { AbsolutePath } from "../../../domain/primitives.ts";
import { GB, MB } from "../../../text/bytes.ts";
import { Host } from "../../host.ts";

interface CloudFootprint {
  // On this Mac: what Remove Download would give back.
  readonly localBytes: number;
  // In the cloud only, at least (dataless folders are not walked).
  readonly cloudOnlyBytes: number;
}

// `du -A -k -s -x <path>`: "<kilobytes>\t<path>"; null for anything else.
export const apparentBytes = (said: string): number | null => {
  const first = said.trim().split(/\s+/)[0] ?? "";
  return /^\d+$/.test(first) ? Number(first) * 1024 : null;
};

export const footprint = (localBytes: number, logicalBytes: number): CloudFootprint => ({
  localBytes,
  cloudOnlyBytes: Math.max(0, logicalBytes - localBytes),
});

// The folder's footprint; null when du did not answer.
export const measureFootprint = (path: AbsolutePath, localBytes: number) =>
  Effect.gen(function* () {
    const said = yield* (yield* Host).run(["du", "-A", "-k", "-s", "-x", path]).pipe(Effect.option);
    const logical = Option.isSome(said) ? apparentBytes(said.value) : null;
    return logical === null ? null : footprint(localBytes, logical);
  });

// "4.3 GB": decimal, as Finder says it.
export const decimal = (bytes: number) =>
  bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.round(bytes / MB)} MB`;
