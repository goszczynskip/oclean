import { Show } from "solid-js";
import { usePlugin } from "@opencode/plugin/gui";
import { openDisk } from "./actions.tsx";
import { Button, SettingsLayout } from "./ui/host.tsx";
import { PlaceholderRows } from "./ui/Placeholder.tsx";
import type { Definition } from "./definition.ts";
import { createEditor } from "./editorState.ts";
import { Actions, DiskNotice, SettingsTab, StatusLine } from "./Settings.tsx";
import { Setup } from "./Setup.tsx";
import { messageOf } from "./words.ts";
import { Card } from "./ui/Bits.tsx";

const OpenDisk = () => {
  const ctx = usePlugin<Definition>();
  const open = () =>
    openDisk(ctx).catch((error: unknown) =>
      ctx.toast.show({
        title: "The Disk panel did not open",
        description: messageOf(error),
        variant: "error",
      }),
    );
  return (
    <Card row>
      <span class="mc-small mc-muted mc-grow">
        What takes your disk and what a run can reclaim is in the Disk panel, beside any session.
      </span>
      <Button size="small" icon="window-analytics" onClick={() => void open()}>
        Open Disk
      </Button>
    </Card>
  );
};

export const SettingsScreen = () => {
  const ctx = usePlugin<Definition>();
  const editor = createEditor(ctx.client);
  return (
    <SettingsLayout
      title={ctx.t("title")}
      description={ctx.t("description")}
      actions={<Actions editor={editor} />}
    >
      <div class="mc-screen">
        <StatusLine editor={editor} />
        <DiskNotice editor={editor} />
        <Show
          when={editor.loaded()}
          fallback={
            <Show
              when={editor.file()._tag !== "Failed"}
              fallback={
                <div class="mc-actions">
                  <Button size="small" icon="refresh" onClick={() => editor.reload()}>
                    Try again
                  </Button>
                </div>
              }
            >
              <PlaceholderRows count={6} label="Reading the settings" />
            </Show>
          }
        >
          {(loaded) => (
            <Show when={editor.draft()} fallback={<Setup editor={editor} home={loaded().home} />}>
              {(config) => (
                <>
                  <OpenDisk />
                  <SettingsTab editor={editor} config={config()} home={loaded().home} />
                </>
              )}
            </Show>
          )}
        </Show>
      </div>
    </SettingsLayout>
  );
};
