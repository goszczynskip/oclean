// Android Studio's SDK Manager owns the SDK. An image is used when an AVD's config.ini names it
// (image.sysdir.1); when an AVD's config cannot be read, nothing is proposed. AVDs hold the
// devices' data: never removed.
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { AbsolutePath, type EpochSeconds } from "../../../domain/primitives.ts";
import type { Claim, OwnerRef } from "../../claim.ts";
import type { SurveyContext } from "../../driver.ts";
import { Host } from "../../host.ts";
import { ActionKind, DriverId, OwnerKey } from "../../ids.ts";
import { expandPattern } from "../shared/probes.ts";
import { freesOf, type Held, notice, toolProposal, trashProposal } from "../shared/proposals.ts";

export const RemoveSystemImage = ActionKind.make("RemoveSystemImage");
export const SystemImageFacts = Schema.Struct({ package: Schema.String });

export const ANDROID: OwnerRef = {
  driver: DriverId.make("packageManagers"),
  key: OwnerKey.make("androidSdk"),
  label: "Android SDK",
};

// "image.sysdir.1=system-images/android-34/google_apis/arm64-v8a/" → the
// image's folder relative to the SDK, without the trailing slash.
export const avdImage = (config: string): string | null => {
  const line = config.split("\n").find((one) => one.trim().startsWith("image.sysdir.1="));
  const value = line?.split("=")[1]?.trim().replace(/\/+$/, "");
  return value === undefined || value === "" ? null : value;
};

// The images the AVDs use, relative to the SDK; null when one could not be read.
const usedImages = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const configs = yield* expandPattern("~/.android/avd/*.avd/config.ini", home);
    const read = yield* Effect.forEach(configs, (path) => host.readText(path));
    if (read.some((one) => one === null)) return null;
    return new Set(read.flatMap((said) => (said === null ? [] : (avdImage(said) ?? []))));
  });

const sdkRoot = (context: SurveyContext) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const named = host.env("ANDROID_HOME") ?? host.env("ANDROID_SDK_ROOT");
    const root = AbsolutePath.make(named ?? join(context.home, "Library/Android/sdk"));
    return (yield* host.exists(root)) ? root : null;
  });

const claim = (path: AbsolutePath, facet: string): Claim => ({
  path,
  owner: ANDROID,
  strength: "Exact",
  evidence: [
    { _tag: "Name", name: "Android SDK", source: "ANDROID_HOME or ~/Library/Android/sdk" },
  ],
  facet,
  boundary: null,
});

export const androidClaims = (context: SurveyContext) =>
  Effect.gen(function* () {
    const root = yield* sdkRoot(context);
    if (root === null) return [];
    const images = yield* expandPattern("~/system-images/*/*/*", root);
    const used = yield* usedImages(context.home);
    const unused = images.filter(
      (image) => used !== null && !used.has(image.slice(root.length + 1)),
    );
    return [claim(root, "SDK"), ...unused.map((image) => claim(image, "unused image"))];
  });

// "…/sdk/system-images/android-34/google_apis/arm64-v8a" → its package name.
const packageOf = (path: AbsolutePath) => ["system-images", ...path.split("/").slice(-3)].join(";");

export const proposeAndroid = (one: Held, now: EpochSeconds) =>
  Effect.gen(function* () {
    if (one.claim.facet === "SDK") {
      return notice({
        owner: ANDROID,
        target: one.claim.path,
        hint: "Android Studio → Settings → Languages & Frameworks → Android SDK removes platforms, NDKs and build tools you no longer build with.",
      });
    }
    const pkg = packageOf(one.claim.path);
    const common = {
      owner: ANDROID,
      kind: RemoveSystemImage,
      frees: freesOf([one.own]),
      risk: "Low" as const,
      regenerates: "Redownloaded" as const,
      guards: [{ _tag: "NotModifiedSince" as const, paths: [one.claim.path] as const, since: now }],
      facts: { package: pkg },
      why: `${pkg}: no virtual device uses this system image; the SDK manager downloads it again when one does.`,
    };
    const sdkmanager = yield* (yield* Host).onPath("sdkmanager");
    return sdkmanager
      ? toolProposal([one.claim.path], ["sdkmanager", "--uninstall", pkg], common)
      : trashProposal([one.claim.path], common);
  });
