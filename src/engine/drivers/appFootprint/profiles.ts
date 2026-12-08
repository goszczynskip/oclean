// An app's cleaning profile: how the app is prepared for a step of it to act (owner decision
// 2026-12-05). The engine only asks the profile: whether the app must be closed at all for the
// step (from the step's real risk), how to close it, and what closing it does that the owner must
// know before agreeing. An app without a profile has the default one: closed for every step, its
// background helpers too (when unsure, keep), by its Quit menu, asked first. Declared in the
// manifest (drivers/manifest.ts); laws: tests/oracles/prepare.oracle.test.ts.
import { ActionKind } from "../../ids.ts";
import {
  ClearCaches,
  ClearOfflineCaches,
  RemoveOldVersions,
  ResetApp,
  Uninstall,
} from "./facts.ts";

// What must not run while a step acts:
// - Closed: nothing of the app, its background helpers (system extension, launch daemon,
//   privileged helper) included;
// - AppOnly: the app's own processes, what its Quit ends; a helper may stay;
// - NotNeeded: the app may run (never asked to close).
export type Need = "Closed" | "AppOnly" | "NotNeeded";

// How the app is closed, in order: its own way first (a command inside its bundle, by path from
// the bundle), then its Quit Apple Event, as its Quit menu does. Never forced.
export type CloseWay =
  | { readonly _tag: "Quit" }
  | {
      readonly _tag: "Command";
      // Inside the app's bundle: `Contents/Resources/bin/docker`.
      readonly inBundle: string;
      readonly args: ReadonlyArray<string>;
    };

export interface AppProfile {
  readonly id: string;
  readonly label: string;
  // The apps it is for (and the bundles they run their app from).
  readonly bundleIds: ReadonlyArray<string>;
  // What each kind of step needs; `other` for the kinds it does not list.
  readonly needs: Readonly<Partial<Record<ActionKind, Need>>> & { readonly other: Need };
  readonly close: ReadonlyArray<CloseWay>;
  // What closing it does besides, said in the ask before the owner agrees.
  readonly closing: string | null;
  // The same in two or three words, beside the app's name in the panel's list of apps to close;
  // null where closing does nothing the owner must weigh.
  readonly note: string | null;
}

const QUIT: CloseWay = { _tag: "Quit" };

// Caches the app makes again: its background helper does not read them (it runs as root, or in
// its own container); the app itself must be closed.
const CACHES_WITH_HELPER_RUNNING = {
  [ClearCaches]: "AppOnly",
  [ClearOfflineCaches]: "AppOnly",
  [RemoveOldVersions]: "AppOnly",
  [ResetApp]: "Closed",
  [Uninstall]: "Closed",
} as const satisfies Partial<Record<ActionKind, Need>>;

export const DEFAULT_PROFILE: AppProfile = {
  id: "default",
  label: "Any app",
  bundleIds: [],
  needs: { other: "Closed" },
  close: [QUIT],
  closing: null,
  note: null,
};

export const appProfiles: ReadonlyArray<AppProfile> = [
  {
    id: "docker-desktop",
    label: "Docker Desktop",
    // Docker.app starts the app inside it (Contents/MacOS/Docker Desktop.app).
    bundleIds: ["com.docker.docker", "com.electron.dockerdesktop"],
    needs: { ...CACHES_WITH_HELPER_RUNNING, other: "Closed" },
    // Its Quit asks to confirm; `docker desktop stop` stops the app and its engine without asking.
    close: [
      { _tag: "Command", inBundle: "Contents/Resources/bin/docker", args: ["desktop", "stop"] },
      QUIT,
    ],
    closing: "Docker Desktop stops its engine: running containers stop",
    note: "containers stop",
  },
  {
    id: "tailscale",
    label: "Tailscale",
    bundleIds: ["io.tailscale.ipn.macsys", "io.tailscale.ipn.macos"],
    needs: { ...CACHES_WITH_HELPER_RUNNING, other: "Closed" },
    close: [QUIT],
    closing: "its network extension stays connected",
    note: null,
  },
  {
    id: "cloudflare-warp",
    label: "Cloudflare WARP",
    bundleIds: ["com.cloudflare.1dot1dot1dot1.macos"],
    needs: { ...CACHES_WITH_HELPER_RUNNING, other: "Closed" },
    close: [QUIT],
    closing: "its daemon stays: WARP stays connected",
    note: null,
  },
];

// The profile of the app with one of these bundle ids (an app and its nested bundles), else the
// default one.
export const profileOf = (bundleIds: ReadonlyArray<string>): AppProfile =>
  appProfiles.find((profile) => profile.bundleIds.some((id) => bundleIds.includes(id))) ??
  DEFAULT_PROFILE;

// What the app's profile says a step of this kind needs.
export const needOf = (profile: AppProfile, kind: ActionKind): Need =>
  profile.needs[kind] ?? profile.needs.other;
