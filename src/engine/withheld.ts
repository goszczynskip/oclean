// A way an owner normally has (its whole removal: Delete app, Remove repo, Delete VM) that its
// driver withholds is still proposed, report-only, as the removal's withheld kind
// (stopRules.ts Removal.withheld), its hint the reason: the owner's stops show the way blocked,
// with why (stops.ts), and a client never re-derives it. Every reason that names the owner's own
// words (config.json's keys, holds) is made here, the one place to re-point them; whether an owner
// is kept, and by what, is told by kept.ts with these words.
import { Schema } from "effect";
import type { ItemKept } from "../domain/measureItem.ts";
import type { AbsolutePath } from "../domain/primitives.ts";
import { actionId, type ActionProposal } from "./action.ts";
import type { OwnerRef } from "./claim.ts";
import type { SectionKey, sections } from "./drivers/manifest.ts";
import { ActionKind } from "./ids.ts";

type Sections = typeof sections;

export const WITHHELD = {
  apps: ActionKind.make("UninstallWithheld"),
  repos: ActionKind.make("RemovalWithheld"),
  docker: ActionKind.make("DeleteWithheld"),
} as const;

export const WithheldFacts = Schema.Struct({ reason: Schema.String });

// How the owner keeps something: its driver's keep list in config.json names it, or a hold does.
export type KeptBy = Exclude<ItemKept["by"], "Running">;

// A key of a driver's config.json section as the file writes it, `<section>.<key>`: one its
// schema has (drivers/manifest.ts `sections`), so renaming the key there fails to compile here.
type FieldOf<S extends SectionKey> = keyof Sections[S]["schema"]["fields"] & string;
const configKey = <S extends SectionKey>(section: S, key: FieldOf<S>) => `${section}.${key}`;

export const CONFIG_KEY = {
  apps: configKey("apps", "keep"),
  repos: configKey("repos", "keep"),
  docker: configKey("docker", "keep"),
} as const;

export const keptReason = (what: keyof typeof CONFIG_KEY, by: KeptBy): string =>
  by === "Hold" ? "kept (hold)" : `kept by ${CONFIG_KEY[what]} in config.json`;

export const SYSTEM_APP = "part of macOS";

export const VM_RUNNING = "it is running: stop it to delete its VM";

export const VM_UNKNOWN = "could not tell whether it runs: stop it to delete its VM";

interface Withheld {
  readonly owner: OwnerRef;
  // The removal's withheld kind (WITHHELD).
  readonly kind: ActionKind;
  readonly target: AbsolutePath;
  readonly reason: string;
  // Where the owner removes it instead (setapp://).
  readonly open?: string | null;
}

export const withheld = ({
  owner,
  kind,
  target,
  reason,
  open = null,
}: Withheld): ActionProposal => ({
  id: actionId(owner, kind, target),
  owner,
  kind,
  targets: [target],
  effect: { _tag: "ReportOnly", hint: reason, open },
  risk: "Low",
  regenerates: "Unknown",
  frees: { _tag: "Unknown" },
  facts: { reason },
  guards: [],
  consent: "Required",
  why: `${owner.label}: ${reason}.`,
});
