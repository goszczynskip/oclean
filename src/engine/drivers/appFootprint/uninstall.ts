// Ported from TrashApp. macOS's apps, kept apps, vendor-uninstaller apps, endpoint security and
// Setapp apps (Setapp keeps their licences) have their deletion withheld, with why
// (engine/withheld.ts). App Store apps and apps the owner may not change leave
// through Finder, which asks for the password.
import { type BundleId, Bytes, type EpochSeconds } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import type { ManagedData, OwnedView } from "../../driver.ts";
import { managedDetails } from "./managed.ts";
import type { Guard } from "../../guard.ts";
import { notRunning } from "./appActions.ts";
import type { InventoryIndex } from "./appIndex.ts";
import { Uninstall, type UninstallFacts, type UninstallVia } from "./facts.ts";
import type { AppDetails, AppPolicy, InstalledBundle } from "./inventory.ts";
import { freesOf, trashProposal } from "./proposal.ts";
import { keptReason, SYSTEM_APP, WITHHELD, withheld } from "../../withheld.ts";
import { runningReason } from "../../protection.ts";
import type { RunningPart } from "../../../domain/running.ts";
import { isAppleSystemApp, isEndpointSecurity, officialUninstallerOf } from "./protection.ts";

const DAY = 86_400;

interface UninstallContext {
  readonly index: InventoryIndex;
  readonly details: AppDetails;
  readonly policy: AppPolicy;
  readonly now: EpochSeconds;
  // What tool drivers manage of apps' data.
  readonly managed: ReadonlyArray<ManagedData>;
  // What runs this cleanup (domain/running.ts): the app the panel runs in is never deleted.
  readonly running: ReadonlyArray<RunningPart>;
}

const unused = (details: AppDetails, policy: AppPolicy, now: EpochSeconds) =>
  details.lastUsed === null || details.lastUsed < now - policy.unusedFor;

const viaOf = (app: InstalledBundle, details: AppDetails): UninstallVia => {
  if (details.cask !== null) return "Homebrew";
  return details.needsPassword || app.store === "appStore" ? "Finder" : "Trash";
};

const labelOf = (held: OwnedView["claims"][number]) =>
  held.claim.evidence.flatMap((one) => {
    if (one._tag === "LaunchAgentProgram") return [one.label];
    return one._tag === "BundleIdPrefix" ? [one.name] : [];
  });

const usedText = (details: AppDetails, now: EpochSeconds, idle: boolean) => {
  if (details.lastUsed === null) return "never seen used";
  const days = Math.floor((now - details.lastUsed) / DAY);
  return idle ? `unused for ${days} days` : `last opened ${days} days ago`;
};

const guardsOf = (
  app: InstalledBundle,
  via: UninstallVia,
  context: UninstallContext,
): ReadonlyArray<Guard> => [
  ...notRunning(app, context.index, Uninstall),
  ...(via === "Homebrew" ? [{ _tag: "ToolAvailable", tool: "brew" } as const] : []),
  ...(via === "Finder"
    ? [{ _tag: "AdminRequired", reason: "Finder asks for the password" } as const]
    : []),
];

// Why the owner keeps the app (apps.keep first, then a hold); null when they do not.
export const keptAppReason = (bundleId: BundleId, policy: AppPolicy): string | null => {
  if (policy.keep.includes(bundleId)) return keptReason("apps", "Config");
  return policy.held.includes(bundleId) ? keptReason("apps", "Hold") : null;
};

// Why the app is not deleted here: the owner keeps it, it holds what runs this cleanup (first,
// so a kept app shows kept whatever else holds it back), macOS's own, or something else removes it;
// null when it may be.
const withholding = (app: InstalledBundle, { policy, running }: UninstallContext) => {
  const kept = keptAppReason(app.bundleId, policy);
  if (kept !== null) return kept;
  const runs = runningReason(app.path, running);
  if (runs !== null) return runs;
  if (app.store === "system" || isAppleSystemApp(app.bundleId)) return SYSTEM_APP;
  const vendor = officialUninstallerOf(app.bundleId);
  if (vendor !== null) return `removed with ${vendor.vendor}'s own uninstaller`;
  if (isEndpointSecurity(app.bundleId))
    return "endpoint security: its own uninstaller or your administrator removes it";
  return app.store === "setapp" ? "uninstalled in Setapp" : null;
};

export const uninstallAction = (
  owned: OwnedView,
  app: InstalledBundle,
  context: UninstallContext,
): ActionProposal | null => {
  const { details, policy, now } = context;
  const reason = withholding(app, context);
  if (reason !== null) {
    const open = app.store === "setapp" ? "setapp://" : null;
    return withheld({ owner: owned.owner, kind: WITHHELD.apps, target: app.path, reason, open });
  }
  const idle = unused(details, policy, now);
  const via = viaOf(app, details);
  const frees = freesOf(owned.claims);
  const facts: UninstallFacts = {
    bundleId: app.bundleId,
    path: app.path,
    lastUsed: details.lastUsed,
    bytes: Bytes.make(frees._tag === "Known" ? frees.bytes : owned.total.bytes),
    needsPassword: details.needsPassword || app.store === "appStore",
    via,
    cask: details.cask,
    launchAgents: owned.claims
      .filter((one) => one.claim.facet === "LaunchAgent")
      .flatMap((one) => labelOf(one)),
    groups: owned.claims
      .filter((one) => one.claim.evidence.some((evidence) => evidence._tag === "AppGroup"))
      .map((one) => one.claim.path.split("/").at(-1) ?? ""),
  };
  const proposal = trashProposal(owned, Uninstall, owned.claims, {
    risk: "High",
    regenerates: "Lost",
    facts,
    guards: guardsOf(app, via, context),
    preselect: false,
    why: `${owned.owner.label}, ${usedText(details, now, idle)}, with all it keeps: settings, logins and local data go too.`,
    details: managedDetails(context.managed, app.bundleId),
  });
  return proposal === null || idle ? proposal : { ...proposal, due: false };
};
