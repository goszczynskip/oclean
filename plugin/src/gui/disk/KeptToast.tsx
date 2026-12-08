import { Card } from "../ui/Bits.tsx";
import { Button, IconButton } from "../ui/host.tsx";
import { Show } from "solid-js";
import type { Keeps } from "./keepState.ts";

// After Ignore: what happened, with Undo, for a few seconds.
export const KeptToast = (props: { keeps: Keeps }) => (
  <Show when={props.keeps.toast()}>
    {(toast) => (
      <Card row label="Kept">
        <span class="mc-grow mc-wrap mc-small" role="status">
          {toast().text}
        </span>
        <Button size="small" variant="ghost" onClick={() => props.keeps.undo()}>
          Undo
        </Button>
        <IconButton
          icon="close"
          label="Dismiss"
          size="small"
          onClick={() => props.keeps.dismiss()}
        />
      </Card>
    )}
  </Show>
);
