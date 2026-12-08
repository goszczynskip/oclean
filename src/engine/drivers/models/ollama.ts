// manifests/<registry>/<namespace>/<name>/<tag> name each model's blobs (blobs/sha256-…), which
// models share.
import { Effect, Schema } from "effect";
import { type AbsolutePath, Bytes } from "../../../domain/primitives.ts";
import { Host } from "../../host.ts";
import { under } from "../shared/claims.ts";
import { readText } from "../shared/probes.ts";

const Blob = Schema.Struct({ digest: Schema.String, size: Bytes });

const Manifest = Schema.fromJsonString(
  Schema.Struct({ config: Schema.optionalKey(Blob), layers: Schema.Array(Blob) }),
);

interface FoundManifest {
  // registry/namespace/name/tag below manifests/.
  readonly segments: readonly [string, string, string, string];
  readonly path: AbsolutePath;
  readonly blobs: ReadonlyArray<typeof Blob.Type>;
}

const DEFAULT_REGISTRY = "registry.ollama.ai";

// The name `ollama rm` takes: "qwen3:8b", or "host/namespace/name:tag".
export const modelName = ([registry, namespace, name, tag]: FoundManifest["segments"]) =>
  registry === DEFAULT_REGISTRY && namespace === "library"
    ? `${name}:${tag}`
    : `${registry === DEFAULT_REGISTRY ? "" : `${registry}/`}${namespace}/${name}:${tag}`;

// Each model's bytes: its blobs no other model has.
export const ownBlobBytes = (
  manifests: ReadonlyArray<FoundManifest>,
): ReadonlyMap<AbsolutePath, number> => {
  const users = new Map<string, number>();
  for (const manifest of manifests) {
    for (const digest of new Set(manifest.blobs.map((blob) => blob.digest))) {
      users.set(digest, (users.get(digest) ?? 0) + 1);
    }
  }
  return new Map(
    manifests.map((manifest) => {
      const unique = new Map(manifest.blobs.map((blob) => [blob.digest, blob.size]));
      const own = [...unique].filter(([digest]) => users.get(digest) === 1);
      return [manifest.path, own.reduce((total, [, size]) => total + size, 0)] as const;
    }),
  );
};

const readManifest = (path: AbsolutePath, segments: FoundManifest["segments"]) =>
  Effect.gen(function* () {
    const text = yield* readText(path);
    if (text === null) return [];
    const decoded = yield* Schema.decodeEffect(Manifest)(text).pipe(Effect.option);
    if (decoded._tag === "None") return [];
    const { config, layers } = decoded.value;
    return [{ segments, path, blobs: [...(config === undefined ? [] : [config]), ...layers] }];
  });

// The segments of each entry one level below `segments`.
const below = (root: AbsolutePath, segments: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const names = yield* (yield* Host).list(under(root, ...segments));
    return names.map((name) => segments.concat(name));
  });

// One level deeper: each path's entries, as the path's segments and a name.
const deeper = (root: AbsolutePath, paths: ReadonlyArray<ReadonlyArray<string>>) =>
  Effect.forEach(paths, (segments) => below(root, segments)).pipe(
    Effect.map((found) => found.flat()),
  );

// manifests/<registry>/<namespace>/<name>/<tag>, each level read once.
export const manifestsIn = (models: AbsolutePath) =>
  Effect.gen(function* () {
    const root = under(models, "manifests");
    const registries = yield* deeper(root, [[]]);
    const namespaces = yield* deeper(root, registries);
    const names = yield* deeper(root, namespaces);
    const tags = yield* deeper(root, names);
    const found = yield* Effect.forEach(tags, (segments) => {
      const [registry = "", namespace = "", name = "", tag = ""] = segments;
      return readManifest(under(root, ...segments), [registry, namespace, name, tag]);
    });
    return found.flat();
  });
