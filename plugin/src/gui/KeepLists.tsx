// "Always keep": each driver's keep list in the draft (src/domain/keepList.ts), the one list the Disk
// panel's Ignore adds to and Stop keeping takes from. Apps by their icon and name, repositories by
// path; what the newest measurement calls each entry comes from the server part (listKept).
import { usePlugin } from "@opencode/plugin/gui";
import { createEffect, createSignal, For, on, Show } from "solid-js";
import type { Config, KeptOwner } from "../rpc.ts";
import { type KeepEntry, keepGroups, repoEntry, sameEntry, withKept } from "../configView.ts";
import type { Definition } from "./definition.ts";
import { nextRpcOf } from "./disk/contract.ts";
import { createIcons } from "./disk/iconState.ts";
import type { Editor } from "./editorState.ts";
import { knownOf } from "./load.ts";
import { createLoad } from "./loadState.ts";
import { isPath } from "./model.ts";
import { AppIcon } from "./ui/Bits.tsx";
import { Button, IconButton, SettingsRow, SettingsSection, TextInput } from "./ui/host.tsx";

interface Shown {
  readonly entry: KeepEntry;
  // What the newest measurement calls it; null when it did not see it.
  readonly named: KeptOwner | null;
}

const NameOf = (props: { shown: Shown; iconOf: (path: string | null) => string }) => (
  <Show
    when={props.shown.entry.section === "apps"}
    fallback={
      <span class="mc-line">
        <span class="mc-mono mc-label">{props.shown.entry.value}</span>
        <Show
          when={props.shown.named !== null && props.shown.named.label !== props.shown.entry.value}
        >
          <span class="mc-meta">{props.shown.named?.label}</span>
        </Show>
      </span>
    }
  >
    <span class="mc-line" title={props.shown.entry.value}>
      <AppIcon src={props.iconOf(props.shown.named?.path ?? null)} />
      <span class="mc-label">{props.shown.named?.label ?? props.shown.entry.value}</span>
    </span>
  </Show>
);

const AddRepo = (props: { editor: Editor; home: string }) => {
  const [path, setPath] = createSignal("");
  const valid = () => isPath(path().trim());
  const add = () => {
    if (!valid()) return;
    const entry = repoEntry(path().trim());
    props.editor.edit((config) => withKept(config, entry, true, props.home));
    setPath("");
  };
  return (
    <SettingsRow
      title={
        <TextInput
          label="Repository to always keep"
          placeholder="~/Workspace/precious"
          value={path()}
          invalid={path() !== "" && !valid()}
          onInput={setPath}
          onSubmit={add}
          class="mc-grow"
        />
      }
    >
      <Button size="small" icon="plus" disabled={!valid()} onClick={add}>
        Add
      </Button>
    </SettingsRow>
  );
};

export const KeepLists = (props: { editor: Editor; config: Config; home: string }) => {
  const ctx = usePlugin<Definition>();
  const rpc = nextRpcOf(ctx.client);
  const named = createLoad(() => rpc.listKept({}), "the keep lists");
  const icons = createIcons(ctx.client);
  // Read again whenever the saved file changes (Save here, Ignore in the panel).
  createEffect(
    on(
      () => props.editor.saved(),
      () => void named.refresh(),
    ),
  );
  const nameOf = (entry: KeepEntry) =>
    knownOf(named.load())?.find(
      (one) => one.section === entry.section && sameEntry(one.value, entry.value, props.home),
    ) ?? null;
  const lists = () =>
    keepGroups(props.config).map((group) =>
      Object.assign({}, group, {
        shown: group.entries.map((entry): Shown => ({ entry, named: nameOf(entry) })),
      }),
    );
  createEffect(() =>
    icons.want(
      lists().flatMap((one) =>
        one.shown.flatMap(({ entry, named: seen }) =>
          entry.section === "apps" && typeof seen?.path === "string" ? [seen.path] : [],
        ),
      ),
    ),
  );
  const remove = (entry: KeepEntry) =>
    props.editor.edit((config) => withKept(config, entry, false, props.home));
  return (
    <div class="mc-dense">
      <SettingsSection
        title="Always keep"
        footer={
          <span class="mc-small mc-muted">
            Kept owners are measured but never removed: not in the Disk panel, not by the daily run.
            Ignore in the Disk panel adds to these lists; Stop keeping there, or Remove here, takes
            an owner off.
          </span>
        }
      >
        <For each={lists()}>
          {(one) => (
            <>
              <SettingsRow title={<span class="mc-strong">{one.title}</span>}>
                <span class="mc-meta">{`${one.section}.keep`}</span>
              </SettingsRow>
              <For
                each={one.shown}
                fallback={
                  <SettingsRow title={<span class="mc-small mc-faint">Nothing kept</span>} />
                }
              >
                {(shown) => (
                  <SettingsRow title={<NameOf shown={shown} iconOf={icons.iconOf} />}>
                    <IconButton
                      icon="outline-trash"
                      size="small"
                      label={`Remove ${shown.named?.label ?? shown.entry.value}`}
                      onClick={() => remove(shown.entry)}
                    />
                  </SettingsRow>
                )}
              </For>
              <Show when={one.section === "repos"}>
                <AddRepo editor={props.editor} home={props.home} />
              </Show>
            </>
          )}
        </For>
      </SettingsSection>
    </div>
  );
};
