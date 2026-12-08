// The disk as Finder tells it: sizes in decimal units, the volume's available
// and purgeable space, and the startup disk's other volumes as System.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Exit, Schema } from "effect";
import { volumeView } from "../src/domain/measure.ts";
import { Bytes } from "../src/domain/primitives.ts";
import {
  ApfsList,
  DiskInfo,
  NsurlCapacities,
  systemVolumesOf,
  withCapacities,
} from "../src/strategy/macos/volume.ts";
import { human } from "../src/text/bytes.ts";
import { human as panelHuman } from "../plugin/src/gui/words.ts";
import { shortSize } from "../plugin/src/gui/measureModel.ts";
import { fixture } from "./support/fixtures.ts";

const decode = <A>(schema: Schema.Codec<A, string>, text: string) =>
  Effect.runSync(Schema.decodeEffect(schema)(text));

const refuses = (schema: Schema.Codec<unknown, string>, text: string) =>
  Exit.isFailure(Effect.runSyncExit(Schema.decodeEffect(schema)(text)));

describe("sizes in decimal units, as Finder counts", () => {
  test("the CLI and the panel say a container of 494,384,795,648 bytes is 494.4 GB", () => {
    assert.equal(human(494_384_795_648), "494.4 GB");
    assert.equal(panelHuman(494_384_795_648), "494.4 GB");
    assert.equal(human(1_500_000), "1.5 MB");
    assert.equal(panelHuman(999), "999 B");
    assert.equal(shortSize(64_100_000_000), "64 GB");
    assert.equal(shortSize(9_500_000_000), "9.5 GB");
  });
});

describe("the volume", () => {
  const statfs = {
    totalBytes: Bytes.make(494_384_795_648),
    availableBytes: Bytes.make(53_651_472_384),
    purgeableBytes: Bytes.make(0),
  };

  test("NSURL's available is Finder's; important usage beyond it is purgeable", () => {
    const capacities = decode(NsurlCapacities, "[494384795648,53651472384,62233006008]\n".trim());
    const volume = withCapacities(statfs, capacities);
    assert.equal(volume.availableBytes, 53_651_472_384);
    assert.equal(volume.purgeableBytes, 62_233_006_008 - 53_651_472_384);
    const view = volumeView(volume);
    assert.equal(view.usedBytes, 494_384_795_648 - 53_651_472_384);
    assert.equal(view.availableBytes, 53_651_472_384);
  });

  test("without the script, available is statfs's; below available, nothing is purgeable", () => {
    assert.deepEqual(withCapacities(statfs, null), statfs);
    assert.deepEqual(withCapacities(statfs, [null, null, null]), statfs);
    assert.equal(
      withCapacities(statfs, [statfs.totalBytes, statfs.availableBytes, Bytes.make(1)])
        .purgeableBytes,
      0,
    );
    assert.ok(refuses(NsurlCapacities, "execution error: Error: TypeError"));
  });

  test("the startup container's volumes besides Data are the System category", () => {
    const container = decode(DiskInfo, fixture("diskutil", "info.json")).APFSContainerReference;
    const volumes = systemVolumesOf(
      decode(ApfsList, fixture("diskutil", "apfs-list.json")),
      container,
    );
    assert.equal(container, "disk3");
    assert.deepEqual(
      volumes.map((volume) => volume.role),
      ["System", "VM", "Preboot", "Recovery", "Update"],
    );
    assert.ok(volumes.every((volume) => volume.role !== "Data"));
    assert.deepEqual(
      systemVolumesOf(decode(ApfsList, fixture("diskutil", "apfs-list.json")), "disk9"),
      [],
    );
    assert.ok(refuses(ApfsList, '{"Containers": [{"ContainerReference": 3}]}'));
  });
});
