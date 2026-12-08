// The platform strategies of the world in memory (the volume and the code
// host): tools whose answers the test scripts through `world.tools`, failing
// as the real ones do when they are not available.
import { Effect, Layer } from "effect";
import { DiskUsageError, PullRequestsError } from "../../src/errors.ts";
import { reasonUnavailable } from "../../src/strategy/availability.ts";
import { DiskUsage } from "../../src/strategy/DiskUsage.ts";
import { PullRequests } from "../../src/strategy/PullRequests.ts";
import type { World } from "./world.ts";

const diskUsageLayer = (world: World) =>
  Layer.succeed(DiskUsage, {
    id: "fake",
    volume: Effect.suspend(() => {
      const volume = world.tools.volume;
      return volume === null
        ? Effect.fail(new DiskUsageError({ tool: "fake", message: "no volume scripted" }))
        : Effect.succeed(volume);
    }),
    systemVolumes: Effect.sync(() => world.tools.systemVolumes),
  });

const pullRequestsLayer = (world: World) =>
  Layer.succeed(PullRequests, {
    id: "fake",
    availability: Effect.sync(() => world.tools.pullRequests),
    merged: (repo, branch) =>
      Effect.suspend(() => {
        const why = reasonUnavailable(world.tools.pullRequests);
        const pulls = world.tools.mergedPulls.get(repo) ?? [];
        return why === null
          ? Effect.succeed(pulls.filter((pull) => pull.branch === branch))
          : Effect.fail(new PullRequestsError({ host: "fake", message: why }));
      }),
    // The merged pull requests, and the others the test scripts.
    states: (repo) =>
      Effect.suspend(() => {
        const why = reasonUnavailable(world.tools.pullRequests);
        const merged = (world.tools.mergedPulls.get(repo) ?? []).map((pull) => ({
          number: pull.number,
          url: pull.url,
          branch: pull.branch,
          state: "Merged" as const,
        }));
        const others = world.tools.otherPulls.get(repo) ?? [];
        return why === null
          ? Effect.succeed([...merged, ...others])
          : Effect.fail(new PullRequestsError({ host: "fake", message: why }));
      }),
  });

export const strategyLayers = (world: World) =>
  Layer.mergeAll(diskUsageLayer(world), pullRequestsLayer(world));
