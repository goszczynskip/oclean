// A volume is only ever the owner's own pick (engine/stopRules.ts). Docker prints no size when it
// removes an item: the step reports what the listing said it held.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Clock, Effect, Schema } from "effect";
import { Bytes, EpochSeconds } from "../../../domain/primitives.ts";
import { reported, type StepOutcome } from "../../../domain/step.ts";
import { human } from "../../../text/bytes.ts";
import { type ActionProposal, actionId } from "../../action.ts";
import { DriverError, type DriverEnv } from "../../driver.ts";
import { Host } from "../../host.ts";
import { ActionId, ActionKind } from "../../ids.ts";
import { toolProposal } from "../shared/proposals.ts";
import type { Detail } from "./detail.ts";
import { usage } from "./engines.ts";
import { ID, type Instance } from "./instances.ts";
import { DOCKER_DAYS } from "./proposals.ts";
import { decodeFacts } from "../../effects.ts";

export const RemoveImage = ActionKind.make("RemoveImage");
export const RemoveContainer = ActionKind.make("RemoveContainer");
export const RemoveVolume = ActionKind.make("RemoveVolume");
export const ITEM_KINDS: ReadonlyArray<ActionKind> = [RemoveImage, RemoveContainer, RemoveVolume];

const Item = Schema.Union([
  Schema.TaggedStruct("Image", { id: Schema.String, ref: Schema.String }),
  Schema.TaggedStruct("Container", { id: Schema.String, name: Schema.String }),
  Schema.TaggedStruct("Volume", { name: Schema.String }),
]);
type Item = typeof Item.Type;

export const ItemFacts = Schema.Struct({
  context: Schema.String,
  item: Item,
  bytes: Schema.NullOr(Bytes),
});
type ItemFacts = typeof ItemFacts.Type;

type Target = ActionProposal["targets"][0];

interface Made {
  readonly instance: Instance;
  readonly context: string;
  readonly target: Target;
}

const docker = (made: Made, ...args: ReadonlyArray<string>) =>
  ["docker", "--context", made.context, ...args] as const;

const offeredOne = (proposal: ActionProposal, detail: string): ActionProposal => ({
  ...proposal,
  id: ActionId.make(`${actionId(proposal.owner, proposal.kind, proposal.targets[0])}#${detail}`),
  due: false,
  preselect: false,
});

const encode = Schema.encodeSync(ItemFacts);

const imageRemoval = (made: Made, image: Detail["images"][number]) => {
  const ref = `${image.repository}:${image.tag}`;
  const facts: ItemFacts = {
    context: made.context,
    item: { _tag: "Image", id: image.id, ref },
    bytes: image.bytes,
  };
  return offeredOne(
    toolProposal([made.target], docker(made, "image", "rm", ref), {
      owner: made.instance.owner,
      kind: RemoveImage,
      frees: { _tag: "Known", bytes: image.bytes },
      risk: "Medium",
      regenerates: "Redownloaded",
      guards: [],
      facts: encode(facts),
      why: `${ref} (${human(image.bytes)}): no container uses it; pulled or built again when needed.`,
    }),
    `image:${image.id}`,
  );
};

const containerRemoval = (made: Made, container: Detail["containers"][number]) => {
  const facts: ItemFacts = {
    context: made.context,
    item: { _tag: "Container", id: container.id, name: container.name },
    bytes: container.bytes,
  };
  const keeps = container.bytes > 0;
  return offeredOne(
    toolProposal([made.target], docker(made, "rm", container.id), {
      owner: made.instance.owner,
      kind: RemoveContainer,
      frees: { _tag: "Known", bytes: container.bytes },
      risk: "Medium",
      regenerates: keeps ? "Lost" : "Rebuilt",
      guards: [],
      facts: encode(facts),
      why: keeps
        ? `${container.name} (${container.status}): removed with the ${human(container.bytes)} changed inside it; its image and volumes stay.`
        : `${container.name} (${container.status}): nothing changed inside it; run it again from ${container.image}.`,
    }),
    `container:${container.id}`,
  );
};

const volumeRemoval = (made: Made, volume: Detail["volumes"][number]) => {
  const facts: ItemFacts = {
    context: made.context,
    item: { _tag: "Volume", name: volume.name },
    bytes: volume.bytes,
  };
  return offeredOne(
    toolProposal([made.target], docker(made, "volume", "rm", volume.name), {
      owner: made.instance.owner,
      kind: RemoveVolume,
      frees: volume.bytes === null ? { _tag: "Unknown" } : { _tag: "Known", bytes: volume.bytes },
      risk: "High",
      regenerates: "Lost",
      guards: [],
      facts: encode(facts),
      why: `Volume ${volume.name}${volume.bytes === null ? "" : ` (${human(volume.bytes)})`}: no container mounts it; its data (a database, say) is deleted for good.`,
    }),
    `volume:${volume.name}`,
  );
};

// Nobody mounts it, by the containers listed and by Docker's own count.
const unmounted = (volume: Detail["volumes"][number]) =>
  volume.usedBy.length === 0 && volume.links === 0;

// What may go one by one: unused tagged images, containers not running,
// volumes nobody mounts.
export const itemProposals = (
  instance: Instance,
  target: Target,
  detail: Detail,
): ReadonlyArray<ActionProposal> => {
  const context = instance.context;
  if (context === null) return [];
  const made = { instance, context, target };
  return [
    ...detail.images.filter((one) => one.containers === 0).map((one) => imageRemoval(made, one)),
    ...detail.containers.map((one) => containerRemoval(made, one)),
    ...detail.volumes.filter((one) => unmounted(one)).map((one) => volumeRemoval(made, one)),
  ];
};

const stillThere = (item: Item, detail: Detail): string | null => {
  if (item._tag === "Image") {
    const image = detail.images.find((one) => one.id === item.id);
    if (image === undefined) return "it is already gone";
    return image.containers === 0 ? null : "a container uses it now";
  }
  if (item._tag === "Container") {
    const found = detail.containers.some((one) => one.id === item.id);
    return found ? null : "it is gone or running now";
  }
  const volume = detail.volumes.find((one) => one.name === item.name);
  if (volume === undefined) return "it is already gone";
  return unmounted(volume) ? null : "a container mounts it now";
};

// Why the planned removal no longer holds; null when it does.
export const itemChanged = (
  action: ActionProposal,
  running: (key: string) => Effect.Effect<Instance | null, never, DriverEnv>,
): Effect.Effect<string | null, never, DriverEnv> =>
  Effect.gen(function* () {
    const facts = yield* decodeFacts(ID, action, ItemFacts).pipe(Effect.orElseSucceed(() => null));
    if (facts === null) return "its facts do not decode";
    const instance = yield* running(action.owner.key);
    if (instance?.state !== "Running") return "the container engine is not running now";
    if (instance.context !== facts.context)
      return "the container engine changed since it was planned";
    const now = yield* Clock.currentTimeMillis;
    const found = yield* usage(
      facts.context,
      EpochSeconds.make(Math.floor(now / 1000)),
      DOCKER_DAYS,
    );
    if (found?.detail === null || found === null) return "Docker did not list what it holds";
    return stillThere(facts.item, found.detail);
  });

// Docker's command; what it frees is what the listing said the item held.
export const removeItem = (action: ActionProposal) =>
  Effect.gen(function* () {
    if (action.effect._tag !== "ToolCommand") {
      return yield* new DriverError({ driver: ID, message: "a removal runs Docker's command" });
    }
    yield* (yield* Host)
      .run(action.effect.argv)
      .pipe(Effect.mapError((error) => new DriverError({ driver: ID, message: error.message })));
    const facts = yield* decodeFacts(ID, action, ItemFacts).pipe(Effect.orElseSucceed(() => null));
    const bytes = facts?.bytes ?? null;
    return { freed: bytes === null ? null : reported(bytes), note: null } satisfies StepOutcome;
  });
