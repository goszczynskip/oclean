// A remote workspace is never judged. .obsolete: only a plain folder name whose value is exactly
// true (as Mole).
//
// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12: lib/clean/app_caches.sh:538-613 (obsolete
// extensions). Orphaned workspace storage is ours (research, §4).
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, Option, Schema } from "effect";
import { AbsolutePath, BundleId, type EpochSeconds } from "../../../domain/primitives.ts";
import type { Claim, OwnerRef } from "../../claim.ts";
import type { SurveyContext } from "../../driver.ts";
import type { Guard } from "../../guard.ts";
import { Host } from "../../host.ts";
import { ActionKind, DriverId, OwnerKey } from "../../ids.ts";
import { expandPattern } from "../shared/probes.ts";
import { freesOf, type Held, nonEmpty, trashProposal } from "../shared/proposals.ts";

export const TrashEditorData = ActionKind.make("TrashEditorData");
export const EditorDataFacts = Schema.Struct({ editor: Schema.String, part: Schema.String });

interface Editor {
  readonly key: string;
  readonly label: string;
  readonly support: string;
  readonly extensions: string;
  readonly bundleId: string;
  readonly app: string;
}

const editors: ReadonlyArray<Editor> = [
  {
    key: "vscode",
    label: "VS Code",
    support: "Library/Application Support/Code",
    extensions: ".vscode/extensions",
    bundleId: "com.microsoft.VSCode",
    app: "/Applications/Visual Studio Code.app",
  },
  {
    key: "cursor",
    label: "Cursor",
    support: "Library/Application Support/Cursor",
    extensions: ".cursor/extensions",
    bundleId: "com.todesktop.230313mzl4w4u92",
    app: "/Applications/Cursor.app",
  },
];

// The editor and its helpers not running.
export const editorGuard = (key: string): ReadonlyArray<Guard> => {
  const editor = editors.find((one) => one.key === key);
  if (editor === undefined) return [];
  return [
    {
      _tag: "ProcessNotRunning",
      bundleIds: [BundleId.make(editor.bundleId)],
      names: [],
      bundlePaths: [AbsolutePath.make(editor.app)],
    },
  ];
};

const ownerOf = (editor: Editor): OwnerRef => ({
  driver: DriverId.make("devToolData"),
  key: OwnerKey.make(editor.key),
  label: editor.label,
});

const claim = (path: AbsolutePath, editor: Editor, facet: string): Claim => ({
  path,
  owner: ownerOf(editor),
  strength: "Exact",
  evidence: [{ _tag: "Name", name: editor.label, source: facet }],
  facet,
  boundary: null,
});

const WorkspaceJson = Schema.fromJsonString(
  Schema.Struct({
    folder: Schema.optional(Schema.String),
    workspace: Schema.optional(Schema.String),
  }),
);

// The local folder or workspace file a workspace.json names; null for a
// remote one or one that cannot be read.
export const workspaceTarget = (said: string): AbsolutePath | null => {
  const decoded = Schema.decodeOption(WorkspaceJson)(said);
  const uri = Option.isSome(decoded)
    ? (decoded.value.folder ?? decoded.value.workspace)
    : undefined;
  if (uri === undefined || !uri.startsWith("file://")) return null;
  return AbsolutePath.make(fileURLToPath(uri));
};

const orphanWorkspaces = (editor: Editor, home: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const pattern = `~/${editor.support}/User/workspaceStorage/*/workspace.json`;
    const files = yield* expandPattern(pattern, home);
    const orphans = yield* Effect.forEach(files, (file) =>
      Effect.gen(function* () {
        const said = yield* host.readText(file);
        const target = said === null ? null : workspaceTarget(said);
        if (target === null || (yield* host.exists(target))) return [];
        return [AbsolutePath.make(file.slice(0, -"/workspace.json".length))];
      }),
    );
    return orphans.flat().map((path) => claim(path, editor, "orphan workspace"));
  });

const Obsolete = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));

// The extension folders .obsolete marks: plain names whose value is true.
export const obsoleteNames = (said: string): ReadonlyArray<string> => {
  const decoded = Schema.decodeOption(Obsolete)(said);
  if (Option.isNone(decoded)) return [];
  return Object.entries(decoded.value).flatMap(([name, value]) =>
    value === true && /^[\w.@-]+$/.test(name) && name !== "." && name !== ".." ? [name] : [],
  );
};

const obsoleteExtensions = (editor: Editor, home: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const root = AbsolutePath.make(join(home, editor.extensions));
    const said = yield* host.readText(AbsolutePath.make(join(root, ".obsolete")));
    if (said === null) return [];
    const names = new Set(yield* host.list(root));
    return obsoleteNames(said)
      .filter((name) => names.has(name))
      .map((name) => claim(AbsolutePath.make(join(root, name)), editor, "obsolete extension"));
  });

export const editorClaims = (context: SurveyContext) =>
  Effect.forEach(editors, (editor) =>
    Effect.all([orphanWorkspaces(editor, context.home), obsoleteExtensions(editor, context.home)]),
  ).pipe(Effect.map((found) => found.flat(2)));

const WHY = {
  "orphan workspace": "state of a folder that no longer exists",
  "obsolete extension": "an extension version the editor already replaced",
} as const;

// One proposal per editor and part, for all its claims of that part.
export const proposeEditor = (
  claims: ReadonlyArray<Held>,
  part: keyof typeof WHY,
  now: EpochSeconds,
) => {
  const mine = claims.filter((held) => held.claim.facet === part);
  const paths = nonEmpty(mine.map((held) => held.claim.path));
  const owner = mine[0]?.claim.owner;
  if (paths === null || owner === undefined) return null;
  return trashProposal(paths, {
    owner,
    kind: TrashEditorData,
    frees: freesOf(mine.map((held) => held.own)),
    risk: "Low",
    // An extension the editor replaced comes from its marketplace again; a
    // gone folder's workspace state is of no use to anyone.
    regenerates: part === "obsolete extension" ? "Redownloaded" : "Unknown",
    guards: [...editorGuard(owner.key), { _tag: "NotModifiedSince", paths, since: now }],
    facts: { editor: owner.key, part },
    why: `${owner.label}: ${mine.length} × ${WHY[part]}.`,
  });
};

export const editorParts = Object.keys(WHY) as ReadonlyArray<keyof typeof WHY>;
