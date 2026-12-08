// The models driver: with ollama, each model is removed with `ollama rm` and
// frees the blobs only it has, and the rest of ~/.ollama is never touched;
// without ollama or its app, the models folder is one leftover and the rest
// of ~/.ollama another (lost, not downloaded again), both with known sizes,
// never ticked, trashed only while Ollama stays absent; with the app but no
// command, it is only reported; LM Studio's models and the Hugging Face
// cache's repositories go one by one, never ticked.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { isDue, safetyOf } from "../src/engine/action.ts";
import { modelsDriver } from "../src/engine/drivers/models/driver.ts";
import { modelsRules } from "../src/engine/rules/models.ts";
import { at, HOME } from "./support/constants.ts";
import {
  checkGuards,
  type Sizes,
  surveyOf,
  type TestHost,
  verifyOn,
} from "./support/engineWorld.ts";
import { guardCoverage } from "./support/guardStops.ts";

const MODELS = at(".ollama/models");
const LIBRARY = `${MODELS}/manifests/registry.ollama.ai/library`;

const manifest = (layers: ReadonlyArray<readonly [string, number]>) =>
  JSON.stringify({
    config: { digest: "sha256:config", size: 1 },
    layers: layers.map(([digest, size]) => ({ digest, size })),
  });

const ollamaHost = (extra: TestHost = {}, onPath = true): TestHost => ({
  answers: onPath ? { "ollama --version": "0.13" } : {},
  texts: {
    [`${LIBRARY}/qwen3/8b`]: manifest([
      ["sha256:shared", 100],
      ["sha256:qwen", 5_000],
    ]),
    [`${LIBRARY}/llama3/latest`]: manifest([
      ["sha256:shared", 100],
      ["sha256:llama", 4_000],
    ]),
  },
  folders: {
    [at(".ollama")]: ["id_ed25519", "models", "history"],
    [MODELS]: ["manifests", "blobs"],
    [`${MODELS}/manifests`]: ["registry.ollama.ai"],
    [`${MODELS}/manifests/registry.ollama.ai`]: ["library"],
    [LIBRARY]: ["qwen3", "llama3"],
    [`${LIBRARY}/qwen3`]: ["8b"],
    [`${LIBRARY}/llama3`]: ["latest"],
    [at(".lmstudio/models")]: ["lmstudio-community"],
    [at(".lmstudio/models/lmstudio-community")]: ["Qwen3-8B-GGUF"],
    [at(".cache/huggingface")]: ["hub"],
    [at(".cache/huggingface/hub")]: ["models--org--name"],
  },
  ...extra,
});

const sizes: Sizes = {
  [HOME]: 1_000_000,
  [at(".ollama")]: 9_800,
  [MODELS]: 9_300,
  [at(".cache/huggingface/hub")]: 3_000,
  [at(".cache/huggingface/hub/models--org--name")]: 3_000,
  [at(".lmstudio/models")]: 7_000,
  [at(".lmstudio/models/lmstudio-community/Qwen3-8B-GGUF")]: 7_000,
};

const machineOf = (host: TestHost) => ({
  drivers: [modelsDriver],
  rules: modelsRules,
  host,
  sizes,
});

const run = (host: TestHost) => surveyOf(machineOf(host));

describe("Ollama", () => {
  test("each model is removed with ollama rm and frees the blobs only it has", async () => {
    const found = await run(ollamaHost());
    const removals = found.proposals.filter((one) => one.kind === "RemoveModel");
    assert.deepEqual(
      removals.map((one) => [
        one.effect._tag === "ToolCommand" ? one.effect.argv.join(" ") : "",
        one.frees._tag === "Known" ? one.frees.bytes : null,
      ]),
      [
        ["ollama rm qwen3:8b", 5_000],
        ["ollama rm llama3:latest", 4_000],
      ],
    );
    // Its key next to the models is Ollama's, and never touched.
    assert.equal(found.map.claims.get(at(".ollama"))?.owner.key, "ollama");
    assert.ok(
      found.proposals
        .filter((one) => one.owner.key === "ollama")
        .every((one) => one.kind === "RemoveModel"),
    );
  });

  test("without ollama or its app the models folder is one leftover, trashed while Ollama stays absent", async () => {
    const found = await run(ollamaHost({}, false));
    const leftover = found.proposals.find((one) => one.kind === "TrashLeftoverModels");
    assert.deepEqual(leftover?.effect, { _tag: "Trash", paths: [MODELS] });
    assert.deepEqual(leftover?.frees, { _tag: "Known", bytes: 9_300 });
    assert.equal(leftover?.risk, "Medium");
    assert.equal(leftover?.preselect, false);
    assert.ok(leftover?.guards.some((guard) => guard._tag === "OwnerAbsent"));
    assert.match(leftover?.why ?? "", /qwen3:8b, llama3:latest/);
    const back = { host: ollamaHost(), sizes };
    assert.ok(leftover);
    assert.deepEqual(await verifyOn(modelsDriver, leftover, found.map, back), {
      _tag: "Stop",
      reasons: ["Ollama is installed again"],
    });
  });

  test("its graph: ~/.ollama holds the models folder, which holds each model; a model is only offered", async () => {
    const found = await run(ollamaHost());
    const nodes = found.graphs.find((one) => one.owner.key === "ollama")?.nodes ?? [];
    const byId = new Map(nodes.map((one) => [one.id as string, one]));
    const models = byId.get(`part:${MODELS}`);
    assert.deepEqual(models?.parent, { _tag: "Node", id: `part:${at(".ollama")}` });
    const removals = found.proposals.filter((one) => one.kind === "RemoveModel");
    for (const removal of removals) {
      const node = byId.get(removal.node?.id ?? "");
      assert.equal(removal.node?.whole, true);
      assert.deepEqual(node?.parent, { _tag: "Node", id: `part:${MODELS}` });
      assert.equal(isDue(removal), false);
    }
    assert.deepEqual(
      removals.map((one) => byId.get(one.node?.id ?? "")?.label),
      ["qwen3:8b", "llama3:latest"],
    );
  });

  test("without Ollama the rest of ~/.ollama is a second leftover, lost once trashed: Destructive", async () => {
    const found = await run(ollamaHost({}, false));
    const data = found.proposals.find((one) => one.kind === "TrashLeftoverData");
    assert.ok(data !== undefined && safetyOf(data) === "Destructive" && isDue(data));
    // It takes several things inside ~/.ollama: placed there, not removing it whole.
    assert.deepEqual(data.node, { id: `part:${at(".ollama")}`, whole: false });
    const models = found.proposals.find((one) => one.kind === "TrashLeftoverModels");
    assert.ok(models !== undefined && safetyOf(models) === "Safe");
    assert.deepEqual(data?.targets, [at(".ollama/id_ed25519"), at(".ollama/history")]);
    assert.deepEqual(data?.frees, { _tag: "Known", bytes: 500 });
    assert.equal(data?.regenerates, "Lost");
    assert.equal(data?.preselect, false);
    assert.ok(data?.guards.some((guard) => guard._tag === "OwnerAbsent"));
  });

  test("with Ollama.app but no command, it is only reported", async () => {
    const host = ollamaHost({}, false);
    const found = await run({
      ...host,
      folders: { ...host.folders, "/Applications": ["Ollama.app"] },
    });
    const ollama = found.proposals.filter((one) => one.owner.key === "ollama");
    assert.deepEqual(
      ollama.map((one) => one.effect._tag),
      ["ReportOnly"],
    );
  });
});

describe("LM Studio and Hugging Face", () => {
  test("each LM Studio model goes alone, while LM Studio is idle", async () => {
    const found = await run(ollamaHost());
    const model = found.proposals.find((one) => one.kind === "TrashModel");
    assert.equal(model?.targets[0], at(".lmstudio/models/lmstudio-community/Qwen3-8B-GGUF"));
    assert.ok(
      model?.guards.some(
        (guard) => guard._tag === "ProcessNotRunning" && guard.names.includes("LM Studio"),
      ),
    );
  });

  test("each Hugging Face repository goes to the Trash alone, never ticked", async () => {
    const found = await run(ollamaHost());
    const hub = found.proposals.filter((one) => one.owner.key === "huggingface");
    assert.deepEqual(
      hub.map((one) => [one.kind, one.targets, one.frees, one.regenerates, one.preselect]),
      [
        [
          "TrashCachedRepo",
          [at(".cache/huggingface/hub/models--org--name")],
          { _tag: "Known", bytes: 3_000 },
          "Redownloaded",
          false,
        ],
      ],
    );
    // Its own node, removed whole; offered (the tool may need it), Safe.
    const [repo] = hub;
    assert.ok(repo !== undefined && !isDue(repo) && safetyOf(repo) === "Safe");
    assert.deepEqual(repo.node, { id: `part:${repo.targets[0]}`, whole: true });
  });

  test("a Hugging Face cache with no repositories is only reported", async () => {
    const host = ollamaHost();
    const found = await run({
      ...host,
      folders: { ...host.folders, [at(".cache/huggingface/hub")]: [".locks"] },
    });
    const hub = found.proposals.filter((one) => one.owner.key === "huggingface");
    assert.deepEqual(
      hub.map((one) => one.effect._tag),
      ["ReportOnly"],
    );
  });
});

describe("law GD1: every guard the driver plans stops its step", () => {
  const coverage = guardCoverage(modelsDriver);

  test("each guard of each planned step, failing alone, stops it", async () => {
    await checkGuards(coverage, machineOf(ollamaHost()));
    // Without ollama: its leftovers.
    const gone = ollamaHost({}, false);
    await checkGuards(coverage, machineOf(gone));
    // Ollama.app without its command, and a Hugging Face cache with no repositories: reports.
    await checkGuards(
      coverage,
      machineOf({ ...gone, folders: { ...gone.folders, "/Applications": ["Ollama.app"] } }),
    );
    const locks = ollamaHost();
    await checkGuards(
      coverage,
      machineOf({
        ...locks,
        folders: { ...locks.folders, [at(".cache/huggingface/hub")]: [".locks"] },
      }),
    );
  });
});
