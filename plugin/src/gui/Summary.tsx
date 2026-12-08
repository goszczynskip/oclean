import { createSignal, For, onMount, Show } from "solid-js";
import { usePlugin } from "@opencode/plugin/gui";
import { type Config, MacCleanup } from "../rpc.ts";
import { Button } from "./ui/host.tsx";
import { PlaceholderRows } from "./ui/Placeholder.tsx";
import type { Definition } from "./definition.ts";
import type { StatusFeed } from "./statusFeed.ts";
import { cleanupName, messageOf, nowSeconds, runState } from "./words.ts";

const statusLine = (feed: StatusFeed) => {
  const status = feed.known();
  if (status === null || status === undefined) return [];
  if (status.running) return ["A cleanup is running now."];
  const latest = status.latest;
  if (latest === null) return ["No runs yet."];
  return [`${cleanupName(latest.createdAt, nowSeconds())}: ${runState(latest.status)}.`];
};

const lines = (config: Config) => [
  `Scan: ${config.repos.roots.join(", ")}`,
  `Archive: ${config.repos.archive_roots.join(", ") || "nothing"}`,
  `Trash without archive: ${config.repos.delete.paths.length} paths, ${config.repos.delete.names.length} name patterns`,
  `Never archive or trash: ${config.repos.keep.length} paths`,
  `Thresholds: artifacts ${config.repos.artifact_days} days, archive ${config.repos.archive_days}, worktrees ${config.repos.worktree_days}, apps ${config.apps.unused_days}`,
];

export const Summary = (props: { feed: StatusFeed }) => {
  const ctx = usePlugin<Definition>();
  // undefined while loading; null when there is no config file yet.
  const [config, setConfig] = createSignal<Config | null>();
  const [failure, setFailure] = createSignal<string | null>(null);
  onMount(() => {
    ctx.client
      .rpc(MacCleanup)
      .config({})
      .then(
        (out) => setConfig(out.config),
        (error: unknown) => setFailure(messageOf(error)),
      );
  });
  return (
    <div class="mc-screen">
      <Show when={failure()}>{(message) => <div class="mc-small mc-danger">{message()}</div>}</Show>
      <Show
        when={config() !== undefined}
        fallback={
          <Show when={failure() === null}>
            <PlaceholderRows count={5} label="Reading the settings" />
          </Show>
        }
      >
        <Show
          when={config()}
          fallback={
            <div class="mc-small mc-muted">
              There is no config yet. The settings page sets one up.
            </div>
          }
        >
          {(current) => (
            <For each={[...statusLine(props.feed), ...lines(current())]}>
              {(line) => <div class="mc-small mc-muted">{line}</div>}
            </For>
          )}
        </Show>
      </Show>
      <div class="mc-actions">
        <Button
          variant="contrast"
          icon="sliders"
          onClick={() => ctx.layout.settings("mac-cleanup")}
        >
          Open Mac cleanup settings
        </Button>
      </div>
    </div>
  );
};
