// System components match case-insensitively (as Mole's is_critical_system_component), the rest
// against the name as written and lower-cased (as Mole's should_protect_data), so `*IME` protects
// input methods without catching every name ending in "ime".
import {
  appleUninstallableApps,
  commonAppWords,
  dataProtectedBundles,
  endpointSecurityPrefixes,
  neverLeftover,
  type OfficialUninstaller,
  officialUninstallers,
  systemCriticalBundles,
  toolNotApp,
} from "../../rules/apps-protection.ts";
import { protectsAny } from "../../../domain/pathPattern.ts";

const asWrittenOrLower = (name: string, patterns: ReadonlyArray<string>) =>
  protectsAny(name, patterns) || protectsAny(name.toLowerCase(), patterns);

const lowered = systemCriticalBundles.map((pattern) => pattern.toLowerCase());

// An Apple system app or component: never uninstalled, never reset.
export const isSystemCritical = (bundleId: string) => protectsAny(bundleId.toLowerCase(), lowered);

// An Apple app the owner may uninstall (Xcode, GarageBand, …).
const isAppleUninstallable = (bundleId: string) =>
  asWrittenOrLower(bundleId, appleUninstallableApps);

// Apple's, and not one of those the owner may uninstall.
export const isAppleSystemApp = (bundleId: string) =>
  isSystemCritical(bundleId) ||
  (bundleId.toLowerCase().startsWith("com.apple.") && !isAppleUninstallable(bundleId));

// An app whose data is never swept as a generic cache nor called a leftover.
export const isDataProtected = (name: string) => asWrittenOrLower(name, dataProtectedBundles);

export const isEndpointSecurity = (name: string) =>
  endpointSecurityPrefixes.some((prefix) => name.toLowerCase().startsWith(prefix));

// Never a leftover, whatever else says so: secrets, system names, services
// whose owner is not an app, command-line tools' caches, endpoint security
// and data-protected apps.
export const neverALeftover = (name: string) =>
  protectsAny(name.toLowerCase(), neverLeftover) ||
  asWrittenOrLower(name, toolNotApp) ||
  isDataProtected(name) ||
  isEndpointSecurity(name);

// The vendor whose own uninstaller must be used for this app; null if none.
export const officialUninstallerOf = (bundleId: string): OfficialUninstaller | null =>
  officialUninstallers.find((one) =>
    one.bundlePrefixes.some((prefix) => bundleId.toLowerCase().startsWith(prefix.toLowerCase())),
  ) ?? null;

const commonWords = new Set(commonAppWords);

// Too generic to tie a folder or a LaunchAgent to an app by name.
export const isCommonWord = (normalisedName: string) => commonWords.has(normalisedName);
