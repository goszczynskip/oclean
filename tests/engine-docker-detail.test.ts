// A container engine item by item, from `docker system df -v --format json`
// as Docker Desktop printed it on a real Mac (tests/fixtures/docker, names
// changed): each image with its size, creation and the containers that use
// it; the containers that are not running; each volume with who mounts it;
// the build cache. Laid out as the instance's graph, each item removable by
// itself, and what the engine's stops take of them.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { type Detail, detailFrom } from "../src/engine/drivers/docker/detail.ts";
import { engineNodes, Nodes } from "../src/engine/drivers/docker/graph.ts";
import type { Instance } from "../src/engine/drivers/docker/instances.ts";
import { itemProposals } from "../src/engine/drivers/docker/items.ts";
import { DriverId, OwnerKey } from "../src/engine/ids.ts";
import { stopActionOf, stopsOf } from "../src/engine/stops.ts";
import { lib } from "./support/constants.ts";
import { fixture } from "./support/fixtures.ts";

const printed = fixture("docker/df-verbose.json");

// The same listing with one image no tag points to and no container uses.
const withDangling = () => {
  const listed = JSON.parse(printed) as { Images: Array<Record<string, string>> };
  const [first] = listed.Images;
  listed.Images.push({
    ...first,
    ID: "sha256:feedfacefeedfacefeedfacefeedface",
    Repository: "<none>",
    Tag: "<none>",
    Containers: "0",
    UniqueSize: "1.14GB",
  });
  return JSON.stringify(listed);
};

const detail = (): Detail => detailFrom(printed) ?? assert.fail("the listing does not decode");

const instance: Instance = {
  kind: "dockerDesktop",
  name: "desktop-linux",
  owner: {
    driver: DriverId.make("docker"),
    key: OwnerKey.make("desktop"),
    label: "Docker Desktop",
  },
  paths: [lib("Containers/com.docker.docker/Data/vms/0/data")],
  state: "Running",
  context: "desktop-linux",
  connection: null,
  remove: null,
  lastStart: null,
};

describe("what Docker lists", () => {
  test("every image, with the containers that use it", () => {
    const { images } = detail();
    assert.equal(images.length, 6);
    const python = images.find((one) => one.repository === "python");
    assert.deepEqual(
      [python?.tag, python?.bytes, python?.containers, python?.usedBy],
      ["3.12-slim", 43_920_000, 0, []],
    );
    assert.ok((python?.created ?? 0) > 1_700_000_000);
    const used = images.filter((one) => one.containers > 0);
    assert.equal(used.length, 3);
  });

  test("dangling images no container uses are one node; one a container uses stays an image", () => {
    assert.deepEqual(detail().dangling, { count: 0, bytes: 0 });
    const more = detailFrom(withDangling());
    assert.deepEqual(more?.dangling, { count: 1, bytes: 1_140_000_000 });
    assert.ok(more?.images.some((one) => one.repository === "<none>" && one.containers === 1));
  });

  test("only containers that are not running, each with its writable layer", () => {
    const { containers } = detail();
    assert.deepEqual(
      containers.map((one) => [one.state, one.bytes]),
      [
        ["exited", 490_000],
        ["exited", 0],
        ["exited", 0],
      ],
    );
  });

  test("each volume with the containers that mount it, running or not", () => {
    const { volumes } = detail();
    const mounted = volumes.find((one) => one.name === "supabase_db_acme-demo-deck");
    assert.deepEqual(mounted?.usedBy, [{ name: "supabase_db_acme-demo-deck", running: true }]);
    assert.deepEqual(
      volumes.filter((one) => one.usedBy.length === 0).map((one) => [one.name, one.links]),
      [
        // Docker counts a container this listing does not show.
        ["supabase_storage_acme-intranet", 1],
        ["supabase_db_acme-events", 0],
        ["supabase_edge_runtime_acme-landing", 0],
      ],
    );
  });

  test("the build cache, and how much of it no build uses", () => {
    assert.deepEqual(detail().buildCache, { bytes: 0, records: 3, idle: 3 });
  });

  test("anything that is not the listing is no detail", () => {
    assert.equal(detailFrom("not json"), null);
    assert.equal(detailFrom(JSON.stringify({ Images: [{ ID: 1 }], BuildCache: null })), null);
  });
});

describe("the instance's graph", () => {
  const nodes = engineNodes("desktop-linux", detailFrom(withDangling()) ?? assert.fail());

  test("context → images, containers, volumes, build cache; every item under its layer", () => {
    const top = nodes.find((one) => one.parent === null);
    assert.equal(top?.id, Nodes.context("desktop-linux"));
    const under = (id: string) =>
      nodes
        .filter((one) => one.parent?._tag === "Node" && one.parent.id === id)
        .map((one) => one.id);
    assert.deepEqual(under(Nodes.context("desktop-linux")), [
      Nodes.images,
      Nodes.containers,
      Nodes.volumes,
      Nodes.buildCache,
    ]);
    assert.equal(under(Nodes.images).length, 7);
    assert.ok(under(Nodes.images).includes(Nodes.dangling));
    assert.equal(under(Nodes.containers).length, 3);
    assert.equal(under(Nodes.volumes).length, 4);
  });

  test("unused images, stopped containers and volumes nothing references are removable one by one", () => {
    const proposals = itemProposals(instance, instance.paths[0] ?? assert.fail(), detail());
    const kinds = Map.groupBy(proposals, (one): string => one.kind);
    assert.equal(kinds.get("RemoveImage")?.length, 3);
    assert.equal(kinds.get("RemoveContainer")?.length, 3);
    assert.equal(kinds.get("RemoveVolume")?.length, 2);
    assert.ok(proposals.every((one) => one.due === false && one.consent === "Required"));
    const image = kinds.get("RemoveImage")?.find((one) => one.why.startsWith("python"));
    assert.deepEqual(image?.effect, {
      _tag: "ToolCommand",
      argv: ["docker", "--context", "desktop-linux", "image", "rm", "python:3.12-slim"],
      cwd: null,
    });
    // What removing a container loses is what changed inside it.
    assert.deepEqual(
      kinds.get("RemoveContainer")?.map((one) => one.regenerates),
      ["Lost", "Rebuilt", "Rebuilt"],
    );
    assert.ok(kinds.get("RemoveVolume")?.every((one) => one.regenerates === "Lost"));
    assert.equal(new Set(proposals.map((one) => one.id)).size, proposals.length);
  });

  test("All unused takes the unused images and stopped containers, never a volume", () => {
    const proposals = itemProposals(instance, instance.paths[0] ?? assert.fail(), detail());
    const [deeper] = stopsOf(
      "docker",
      proposals.map((one) => stopActionOf(one)),
      nodes,
    ).stops;
    assert.equal(deeper?.label, "All unused");
    assert.equal(deeper?.actions.length, 6);
    assert.ok(deeper?.actions.every((id) => !id.includes("#volume:")));
  });
});
