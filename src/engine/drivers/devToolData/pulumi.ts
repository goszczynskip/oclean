// Pulumi keeps every plugin version any project asked for until removed; a project that pins an
// older one downloads it again. The `<folder>.lastused` file pulumi touches on each use is its
// plugin's (claimed and removed with it, and watched as its last use).
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { AbsolutePath, type EpochSeconds } from "../../../domain/primitives.ts";
import type { Claim, OwnerRef } from "../../claim.ts";
import type { SurveyContext } from "../../driver.ts";
import { toolIdle } from "../../guard.ts";
import { Host, type PathStat } from "../../host.ts";
import { ActionKind, DriverId, OwnerKey } from "../../ids.ts";
import { freesOf, type Held, toolProposal, trashProposal } from "../shared/proposals.ts";
import { oldVersions } from "../shared/versions.ts";

export const RemovePlugin = ActionKind.make("RemovePlugin");
export const PluginFacts = Schema.Struct({
  kind: Schema.String,
  name: Schema.String,
  version: Schema.String,
});

export const PULUMI: OwnerRef = {
  driver: DriverId.make("devToolData"),
  key: OwnerKey.make("pulumi"),
  label: "Pulumi plugins",
};

export interface Plugin {
  readonly kind: string;
  readonly name: string;
  readonly version: string;
}

// "resource-azure-native-v2.15.0" → resource, azure-native, 2.15.0; null for
// lock files and partial downloads.
export const pluginOf = (folder: string): Plugin | null => {
  const match = /^(resource|language|analyzer|converter|tool)-(.+)-v(\d[\w.+-]*)$/.exec(folder);
  const extra = [".lock", ".partial", LAST_USED].some((suffix) => folder.endsWith(suffix));
  if (match === null || extra) return null;
  const [, kind, name, version] = match;
  if (kind === undefined || name === undefined || version === undefined) return null;
  return { kind, name, version };
};

const claim = (path: AbsolutePath, facet: string): Claim => ({
  path,
  owner: PULUMI,
  strength: "Exact",
  evidence: [{ _tag: "Name", name: "Pulumi", source: "~/.pulumi/plugins" }],
  facet,
  boundary: null,
});

export const pulumiClaims = (context: SurveyContext) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const root = AbsolutePath.make(
      join(host.env("PULUMI_HOME") ?? join(context.home, ".pulumi"), "plugins"),
    );
    if (!(yield* host.exists(root))) return [];
    const names = yield* host.list(root);
    const folders = yield* Effect.filter(names, (name) =>
      host.stat(AbsolutePath.make(join(root, name))).pipe(Effect.map(isFolder)),
    );
    const plugins = folders.flatMap((folder) => {
      const plugin = pluginOf(folder);
      if (plugin === null) return [];
      const path = AbsolutePath.make(join(root, folder));
      return [{ group: `${plugin.kind} ${plugin.name}`, version: plugin.version, path }];
    });
    const old = new Set(oldVersions(plugins, 1).map((one) => one.path));
    const facetOf = (path: AbsolutePath) => (old.has(path) ? "old" : "newest");
    const lastUsed = plugins.flatMap((one) =>
      names.includes(`${one.path.split("/").at(-1)}${LAST_USED}`)
        ? [claim(lastUsedOf(one.path), facetOf(one.path))]
        : [],
    );
    return [
      claim(root, "Plugins"),
      ...plugins.map((one) => claim(one.path, facetOf(one.path))),
      ...lastUsed,
    ];
  });

const LAST_USED = ".lastused";

const lastUsedOf = (plugin: AbsolutePath) => AbsolutePath.make(`${plugin}${LAST_USED}`);

const isFolder = (stat: PathStat | null) => stat?.kind === "directory";

export const proposePlugin = (one: Held, now: EpochSeconds) =>
  Effect.gen(function* () {
    const name = one.claim.path.split("/").at(-1) ?? "";
    const plugin = name.endsWith(LAST_USED) ? null : pluginOf(name);
    if (one.claim.facet !== "old" || plugin === null) return null;
    const host = yield* Host;
    const lastUsed = lastUsedOf(one.claim.path);
    const used = (yield* host.exists(lastUsed)) ? [lastUsed] : [];
    const common = {
      owner: PULUMI,
      kind: RemovePlugin,
      frees: freesOf([one.own]),
      risk: "Low" as const,
      regenerates: "Redownloaded" as const,
      guards: [
        toolIdle("pulumi"),
        { _tag: "NoOpenHandles" as const, paths: [one.claim.path] as const },
        {
          _tag: "NotModifiedSince" as const,
          paths: [one.claim.path, ...used] as const,
          since: now,
        },
      ],
      facts: { ...plugin },
      why: `Pulumi ${plugin.kind} plugin ${plugin.name} ${plugin.version}: a newer version is installed; a project pinned to this one downloads it again.`,
    };
    if (yield* host.onPath("pulumi")) {
      const argv = [
        "pulumi",
        "plugin",
        "rm",
        plugin.kind,
        plugin.name,
        plugin.version,
        "--yes",
      ] as const;
      return toolProposal([one.claim.path], argv, common);
    }
    const lock = AbsolutePath.make(`${one.claim.path}.lock`);
    const withLock = (yield* host.exists(lock)) ? [lock] : [];
    return trashProposal([one.claim.path, ...withLock, ...used], common);
  });
