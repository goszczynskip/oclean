// "Where drivers scan": each driver whose choice config.json makes and that can scan more than this
// Mac's disk (src/domain/driverMedia.ts), the media it scans (its section's `media`, else its
// defaults) and the mounts it names, each removed or added in the draft. What a driver supports is
// the engine's: nothing else is offered.
import { createSignal, For, Show } from "solid-js";
import type { Config } from "../rpc.ts";
import {
  type Medium,
  mediumWords,
  type ScanRow,
  scanRows,
  withScannedMedium,
  withScannedMount,
} from "../configView.ts";
import type { Editor } from "./editorState.ts";
import { isPath } from "./model.ts";
import { Button, IconButton, SettingsRow, SettingsSection, TextInput } from "./ui/host.tsx";

const scanned = (row: ScanRow): ReadonlyArray<string> => row.media ?? row.defaults;

const AddMount = (props: { editor: Editor; row: ScanRow }) => {
  const [path, setPath] = createSignal("");
  const valid = () => isPath(path().trim()) && !props.row.mounts.includes(path().trim());
  const add = () => {
    if (!valid()) return;
    props.editor.edit((config) => withScannedMount(config, props.row, path().trim(), true));
    setPath("");
  };
  return (
    <SettingsRow
      title={
        <TextInput
          label={`Mount ${props.row.label} may enter`}
          placeholder="/Volumes/Work"
          value={path()}
          invalid={path() !== "" && !valid()}
          onInput={setPath}
          onSubmit={add}
          class="mc-grow"
        />
      }
    >
      <Button size="small" icon="plus" disabled={!valid()} onClick={add}>
        Add mount
      </Button>
    </SettingsRow>
  );
};

const Driver = (props: { editor: Editor; row: ScanRow }) => {
  const unchosen = () => props.row.supports.filter((one) => !scanned(props.row).includes(one));
  const set = (medium: Medium, on: boolean) =>
    props.editor.edit((config) => withScannedMedium(config, props.row, medium, on));
  return (
    <>
      <SettingsRow title={<span class="mc-strong">{props.row.label}</span>}>
        <span class="mc-meta">
          {`${props.row.key}.media${props.row.media === null ? " (default)" : ""}`}
        </span>
      </SettingsRow>
      <For
        each={scanned(props.row)}
        fallback={<SettingsRow title={<span class="mc-small mc-faint">No medium</span>} />}
      >
        {(medium) => (
          <SettingsRow
            title={
              <span class="mc-line">
                <span class="mc-mono mc-label">{medium}</span>
                <span class="mc-meta">{mediumWords(medium as Medium)}</span>
              </span>
            }
          >
            <IconButton
              icon="outline-trash"
              size="small"
              label={`Stop scanning ${medium} for ${props.row.label}`}
              onClick={() => set(medium as Medium, false)}
            />
          </SettingsRow>
        )}
      </For>
      <Show when={unchosen().length > 0}>
        <SettingsRow title={<span class="mc-small mc-muted">Also scan</span>}>
          <For each={unchosen()}>
            {(medium) => (
              <Button size="small" icon="plus" onClick={() => set(medium, true)}>
                {medium}
              </Button>
            )}
          </For>
        </SettingsRow>
      </Show>
      <For each={props.row.mounts}>
        {(mount) => (
          <SettingsRow
            title={
              <span class="mc-line">
                <span class="mc-mono mc-label">{mount}</span>
                <span class="mc-meta">{`${props.row.key}.mounts`}</span>
              </span>
            }
          >
            <IconButton
              icon="outline-trash"
              size="small"
              label={`Remove ${mount} from ${props.row.label}`}
              onClick={() =>
                props.editor.edit((config) => withScannedMount(config, props.row, mount, false))
              }
            />
          </SettingsRow>
        )}
      </For>
      <AddMount editor={props.editor} row={props.row} />
    </>
  );
};

// A driver shows when it can scan more than one medium, or the file chooses for it.
const shown = (row: ScanRow) =>
  row.supports.length > 1 || row.media !== null || row.mounts.length > 0;

export const ScanLists = (props: { editor: Editor; config: Config }) => (
  <div class="mc-dense">
    <SettingsSection
      title="Where drivers scan"
      footer={
        <span class="mc-small mc-muted">
          A driver scans only these media, and the mounts it names when their medium is one it
          supports; the measurement lists every place no driver scans. Nothing is trashed or deleted
          on a network or VM share. Every other driver scans this Mac's disk only.
        </span>
      }
    >
      <For each={scanRows(props.config).filter((row) => shown(row))}>
        {(row) => <Driver editor={props.editor} row={row} />}
      </For>
    </SettingsSection>
  </div>
);
