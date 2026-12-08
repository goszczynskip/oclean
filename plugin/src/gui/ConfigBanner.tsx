import { createSignal, For, Show } from "solid-js";
import { usePlugin } from "@opencode/plugin/gui";
import type { RunView } from "../rpc.ts";
import { startRun } from "./actions.tsx";
import { Button } from "./ui/host.tsx";
import type { Definition } from "./definition.ts";
import { formatConfigChange } from "./reviewModel.ts";
import { messageOf } from "./words.ts";
import { Card } from "./ui/Bits.tsx";

export const ConfigBanner = (props: { view: RunView; onStarted?: (() => void) | undefined }) => {
  const ctx = usePlugin<Definition>();
  const [busy, setBusy] = createSignal(false);
  const [failure, setFailure] = createSignal<string | null>(null);
  const start = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const refresh = () => props.onStarted?.();
      await startRun(ctx, { refresh }, ctx.sessions.current()?.id ?? null);
    } catch (error) {
      setFailure(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card tone="warning">
      <div class="mc-actions">
        <span class="mc-strong mc-grow">Settings changed since this run was planned</span>
        <Button size="small" busy={busy()} disabled={busy()} onClick={() => void start()}>
          Start new run
        </Button>
      </div>
      <ul class="mc-bullets">
        <For each={props.view.configDiff}>
          {(change) => <li class="mc-mono">{formatConfigChange(change)}</li>}
        </For>
      </ul>
      <div class="mc-small mc-muted">
        Newly kept items stay protected when you continue. Start a new run to re-scan with the
        updated settings.
      </div>
      <Show when={failure()}>{(message) => <div class="mc-small mc-danger">{message()}</div>}</Show>
    </Card>
  );
};
