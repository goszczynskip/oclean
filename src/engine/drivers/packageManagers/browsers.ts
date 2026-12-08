// Each Playwright/Puppeteer install downloads its own revision and never removes the old ones; a
// project pinned to an older one downloads it again.
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { AbsolutePath, type EpochSeconds } from "../../../domain/primitives.ts";
import type { Claim, OwnerRef } from "../../claim.ts";
import type { OwnedView, SurveyContext } from "../../driver.ts";
import { Host } from "../../host.ts";
import { ActionKind, DriverId, OwnerKey } from "../../ids.ts";
import { expandPattern } from "../shared/probes.ts";
import { freesOf, type Held, trashProposal } from "../shared/proposals.ts";
import { oldVersions, type Versioned } from "../shared/versions.ts";

export const TrashOldBrowser = ActionKind.make("TrashOldBrowser");
export const OldBrowserFacts = Schema.Struct({ browser: Schema.String, version: Schema.String });

const ID = DriverId.make("packageManagers");

const owner = (key: string, label: string): OwnerRef => ({
  driver: ID,
  key: OwnerKey.make(key),
  label,
});

const PLAYWRIGHT = owner("playwright", "Playwright browsers");
const PUPPETEER = owner("puppeteer", "Puppeteer browsers");

// "chromium_headless_shell-1248" → chromium_headless_shell, 1248.
export const playwrightRevision = (path: AbsolutePath): Versioned | null => {
  const name = path.split("/").at(-1) ?? "";
  const match = /^([a-z_]+)-(\d+)$/.exec(name);
  if (match?.[1] === undefined || match[2] === undefined) return null;
  return { group: match[1], version: match[2], path };
};

// ".../chrome/mac_arm-157.0.8103.78" → chrome mac_arm, 157.0.8103.78.
export const puppeteerVersion = (path: AbsolutePath): Versioned | null => {
  const [browser, folder] = path.split("/").slice(-2);
  const dash = folder?.indexOf("-") ?? -1;
  if (browser === undefined || folder === undefined || dash <= 0) return null;
  return { group: `${browser} ${folder.slice(0, dash)}`, version: folder.slice(dash + 1), path };
};

const claimsOf = (
  root: AbsolutePath,
  found: ReadonlyArray<Versioned>,
  who: OwnerRef,
): ReadonlyArray<Claim> => {
  const old = new Set(oldVersions(found, 1).map((one) => one.path));
  const base = { owner: who, strength: "Exact" as const, boundary: null };
  return [
    {
      ...base,
      path: root,
      facet: "Browsers",
      evidence: [{ _tag: "Name", name: who.label, source: root }],
    },
    ...found.map((one): Claim => ({
      ...base,
      path: one.path,
      facet: old.has(one.path) ? "old" : "newest",
      evidence: [{ _tag: "Name", name: `${one.group} ${one.version}`, source: root }],
    })),
  ];
};

const located = (
  root: AbsolutePath,
  pattern: string,
  parse: typeof playwrightRevision,
  who: OwnerRef,
) =>
  Effect.gen(function* () {
    if (!(yield* (yield* Host).exists(root))) return [];
    const paths = yield* expandPattern(pattern, root);
    return claimsOf(
      root,
      paths.flatMap((path) => parse(path) ?? []),
      who,
    );
  });

export const browserClaims = (context: SurveyContext) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const playwright = AbsolutePath.make(
      host.env("PLAYWRIGHT_BROWSERS_PATH") ?? join(context.home, "Library/Caches/ms-playwright"),
    );
    const puppeteer = AbsolutePath.make(
      host.env("PUPPETEER_CACHE_DIR") ?? join(context.home, ".cache/puppeteer"),
    );
    const one = yield* located(playwright, "~/*", playwrightRevision, PLAYWRIGHT);
    const two = yield* located(puppeteer, "~/*/*", puppeteerVersion, PUPPETEER);
    return [...one, ...two];
  });

export const isBrowserOwner = (owned: OwnedView) =>
  owned.owner.key === PLAYWRIGHT.key || owned.owner.key === PUPPETEER.key;

export const proposeOldBrowser = (owned: OwnedView, one: Held, now: EpochSeconds) => {
  if (one.claim.facet !== "old") return null;
  const parsed = playwrightRevision(one.claim.path) ?? puppeteerVersion(one.claim.path);
  if (parsed === null) return null;
  const facts: typeof OldBrowserFacts.Encoded = { browser: parsed.group, version: parsed.version };
  return trashProposal([one.claim.path], {
    owner: owned.owner,
    kind: TrashOldBrowser,
    frees: freesOf([one.own]),
    risk: "Low",
    regenerates: "Redownloaded",
    guards: [
      { _tag: "NoOpenHandles", paths: [one.claim.path] },
      { _tag: "NotModifiedSince", paths: [one.claim.path], since: now },
    ],
    facts,
    why: `${owned.owner.label}: ${parsed.group} ${parsed.version} is older than the newest one kept; a project that pins it downloads it again.`,
  });
};
