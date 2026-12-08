import { createSignal, Show } from "solid-js";
import { MacCleanup } from "../rpc.ts";
import { usePlugin } from "@opencode/plugin/gui";
import { Button } from "./ui/host.tsx";
import type { Definition } from "./definition.ts";
import type { StatusFeed } from "./statusFeed.ts";
import { human, messageOf, runState } from "./words.ts";
import { Spinner } from "./ui/Placeholder.tsx";

// The run of a session, if it is a cleanup run's session.
export const runOfSession = (feed: StatusFeed, session: string) => feed.known()?.sessions[session];

export const RunHeader = (props: { feed: StatusFeed; run: string; compact: boolean }) => {
  const ctx = usePlugin<Definition>();
  // The feed knows the newest run; an older run's session shows just its name.
  const latest = () => {
    const found = props.feed.known()?.latest;
    return found?.ref === props.run ? found : undefined;
  };
  const running = () => latest() !== undefined && props.feed.known()?.running === true;
  const waiting = () => {
    const found = latest();
    return found?.status === "AwaitingConsent" ? found.awaiting : 0;
  };
  const decided = () => (waiting() > 0 ? (latest()?.decided ?? 0) : 0);
  const [continuing, setContinuing] = createSignal(false);
  const continueRun = async () => {
    setContinuing(true);
    try {
      await ctx.client
        .rpc(MacCleanup)
        .decide({ run: props.run, decisions: [], discardChanges: false, hold: false });
    } catch (error) {
      ctx.toast.show({ title: "Mac cleanup", description: messageOf(error), variant: "error" });
    } finally {
      setContinuing(false);
      props.feed.refresh();
    }
  };
  return (
    <div class="mc-line">
      <Show when={running()}>
        <Spinner />
      </Show>
      <Show when={!props.compact}>
        <span class="mc-meta">
          Mac cleanup
          <Show when={latest()}>
            {(found) => <>: {running() ? "running" : runState(found().status)}</>}
          </Show>
          <Show when={waiting() > 0}>
            {" "}
            · {waiting()} wait · {human(latest()?.frees ?? 0)}
          </Show>
        </span>
      </Show>
      <Show when={decided() > 0}>
        <Button
          size="small"
          variant="contrast"
          busy={continuing()}
          onClick={() => void continueRun()}
        >
          Continue run
        </Button>
      </Show>
    </div>
  );
};
