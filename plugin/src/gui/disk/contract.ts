import type { Context } from "@opencode/plugin/gui";
import type { ItemNode } from "../../rpc.ts";
import { MacCleanup, Stop } from "../../rpc.ts";

export { Stop };

export type PrState = "open" | "merged" | "closed" | "draft";

export interface PullRequest {
  readonly number: number;
  readonly state: PrState;
  readonly url: string | null;
}

type PullRequestLink = Extract<ItemNode["facts"], { _tag: "Branch" }>["pr"];

const PR_STATES: Record<NonNullable<PullRequestLink>["state"], PrState> = {
  Open: "open",
  Draft: "draft",
  Merged: "merged",
  Closed: "closed",
};

// A branch's pull request; null without one.
export const pullRequestOf = (link: PullRequestLink): PullRequest | null =>
  link === null ? null : { number: link.number, state: PR_STATES[link.state], url: link.url };

export type BranchLocation = "local" | "remote" | "both";

// The plugin's RPC client, for the methods the panel added (ignoreOwner,
// unignoreOwner, listKept, appIcons).
export const nextRpcOf = (client: Context["client"]) => client.rpc(MacCleanup);
export type NextRpc = ReturnType<typeof nextRpcOf>;
