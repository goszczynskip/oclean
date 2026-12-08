// Who a Library folder belongs to, by the app-footprint precedence: Apple's
// own first, then container metadata, app groups (shared ones never one
// app's), exact bundle ids, bundle-id prefixes and exact names; what nothing
// installed claims is a leftover only when it is bundle-id-shaped.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { AbsolutePath, BundleId } from "../src/domain/primitives.ts";
import { indexInventory } from "../src/engine/drivers/appFootprint/appIndex.ts";
import { classify, type LibraryEntry } from "../src/engine/drivers/appFootprint/classify.ts";
import type {
  ContainerMetadata,
  InstalledBundle,
} from "../src/engine/drivers/appFootprint/inventory.ts";
import { AppGroupId, TeamId } from "../src/engine/ids.ts";
import { at } from "./support/constants.ts";

const team = TeamId.make("ABCDE12345");
const app = (
  bundleId: string,
  name: string,
  groups: ReadonlyArray<string> = [],
): InstalledBundle => ({
  bundleId: BundleId.make(bundleId),
  path: AbsolutePath.make(`/Applications/${name}.app`),
  kind: "app",
  parent: null,
  name,
  displayName: null,
  executable: name,
  teamId: team,
  appGroups: groups.map((group) => AppGroupId.make(group)),
  store: "direct",
  electronName: null,
});
const extension: InstalledBundle = {
  ...app("com.acme.writer.share", "Share"),
  kind: "extension",
  parent: BundleId.make("com.acme.writer"),
  path: AbsolutePath.make("/Applications/Writer.app/Contents/PlugIns/Share.appex"),
};

const index = indexInventory({
  complete: true,
  bundles: [
    app("com.acme.writer", "Writer", ["ABCDE12345.com.acme.suite"]),
    app("com.acme.sheets", "Sheets", ["ABCDE12345.com.acme.suite"]),
    app("com.acme.notes", "Notes Pro", ["group.com.acme.notes"]),
    extension,
    app("io.short.ab", "Ab"),
  ],
});

const entry = (
  folder: LibraryEntry["folder"],
  name: string,
  found: ContainerMetadata | null = null,
): LibraryEntry => ({
  folder,
  name,
  metadata:
    folder === "Containers"
      ? found === null
        ? { _tag: "Missing" }
        : { _tag: "Found", metadata: found }
      : null,
});

const ownerOf = (found: ReturnType<typeof classify>) =>
  found._tag === "Owned" ? found.app.bundleId : found._tag;

describe("classify", () => {
  test("Apple's own folders are not claimed", () => {
    assert.equal(classify(entry("Caches", "com.apple.Safari"), index)._tag, "Apple");
    assert.equal(classify(entry("Group Containers", "group.com.apple.notes"), index)._tag, "Apple");
  });

  test("a container belongs to the top-level app of the bundle its metadata names", () => {
    const meta = { identifier: "com.acme.writer.share", applicationBundle: null, teamId: team };
    assert.equal(
      ownerOf(classify(entry("Containers", "0D1E…UUID", meta), index)),
      "com.acme.writer",
    );
  });

  test("a container of an uninstalled app by an installed vendor is ambiguous, not a leftover", () => {
    const meta = { identifier: "com.acme.retired", applicationBundle: null, teamId: team };
    assert.equal(classify(entry("Containers", "com.acme.retired", meta), index)._tag, "Ambiguous");
  });

  test("a container whose metadata nobody installed names is a leftover; unreadable metadata is unknown", () => {
    const meta = { identifier: "com.gone.app", applicationBundle: null, teamId: null };
    assert.equal(classify(entry("Containers", "com.gone.app", meta), index)._tag, "Leftover");
    assert.equal(classify(entry("Containers", "com.gone.app"), index)._tag, "Unknown");
  });

  test("a group listed by several apps is shared, by one app is that app's", () => {
    const shared = classify(entry("Group Containers", "ABCDE12345.com.acme.suite"), index);
    assert.equal(shared._tag, "Shared");
    assert.equal(
      ownerOf(classify(entry("Group Containers", "group.com.acme.notes"), index)),
      "com.acme.notes",
    );
  });

  test("exact bundle ids, with their file suffixes, and installed prefixes", () => {
    assert.equal(
      ownerOf(classify(entry("Preferences", "com.acme.writer.plist"), index)),
      "com.acme.writer",
    );
    assert.equal(
      ownerOf(classify(entry("Caches", "com.acme.writer.ShipIt"), index)),
      "com.acme.writer",
    );
  });

  test("names match exactly after normalising, never by substring, never short ones", () => {
    assert.equal(
      ownerOf(classify(entry("Application Support", "Notes Pro"), index)),
      "com.acme.notes",
    );
    assert.equal(classify(entry("Application Support", "Notes"), index)._tag, "Unknown");
    assert.equal(classify(entry("Application Support", "Ab"), index)._tag, "Unknown");
  });

  test("bundle-id-shaped names nobody installed are leftovers; plain names are unknown", () => {
    assert.equal(classify(entry("Caches", "com.vendor.gone"), index)._tag, "Leftover");
    assert.equal(classify(entry("Application Support", "Some Game"), index)._tag, "Unknown");
  });

  test("a name two installed apps share claims for neither", () => {
    const shim = {
      ...app("com.browser.app.abcdef", "Notes Pro"),
      path: at("Applications/Browser Apps/Notes Pro.app"),
    };
    const both = indexInventory({
      complete: true,
      bundles: [app("com.acme.notes", "Notes Pro"), shim],
    });
    assert.equal(classify(entry("Application Support", "Notes Pro"), both)._tag, "Unknown");
  });

  test("tools' reverse-DNS caches and secrets are never leftovers", () => {
    assert.equal(classify(entry("Caches", "org.swift.swiftpm"), index)._tag, "Unknown");
    assert.equal(classify(entry("Caches", "com.vendor.ssh-agent"), index)._tag, "Unknown");
    assert.equal(classify(entry("Caches", "com.agilebits.onepassword7"), index)._tag, "Unknown");
  });

  test("a container whose metadata we may not read is unreadable, never a leftover", () => {
    const unreadable = {
      folder: "Containers",
      name: "com.gone.app",
      metadata: { _tag: "Unreadable" },
    } as const;
    assert.equal(classify(unreadable, index)._tag, "Unreadable");
  });
});
