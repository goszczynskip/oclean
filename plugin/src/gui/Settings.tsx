import { Match, Show, Switch as Branch } from "solid-js";
import type { Config } from "../rpc.ts";
import { Advanced } from "./Advanced.tsx";
import { AppsTable } from "./AppsTable.tsx";
import { Button, SettingsSection } from "./ui/host.tsx";
import { DailyRun, Display } from "./DailyRun.tsx";
import type { Editor } from "./editorState.ts";
import { FoldersTable } from "./FoldersTable.tsx";
import { KeepLists } from "./KeepLists.tsx";
import { ScanLists } from "./ScanLists.tsx";
import { ScheduleRow } from "./ScheduleRow.tsx";
import { planned } from "./words.ts";
import { Card } from "./ui/Bits.tsx";

export const StatusLine = (props: { editor: Editor }) => (
  <Branch>
    <Match when={props.editor.failure()}>
      {(message) => <div class="mc-small mc-danger">{message()}</div>}
    </Match>
    <Match when={props.editor.saved() !== null && props.editor.preview()}>
      {(preview) => <div class="mc-small mc-muted">{planned(preview())}</div>}
    </Match>
    <Match when={props.editor.status()._tag === "Saved"}>
      <div class="mc-small mc-muted">
        Saved to {props.editor.loaded()?.path}. The next run uses it.
      </div>
    </Match>
  </Branch>
);

// config.json changed on disk while the owner has a draft: their draft stays
// until they take the file's version.
export const DiskNotice = (props: { editor: Editor }) => (
  <Show when={props.editor.diskChanged()}>
    <Card row>
      <span class="mc-small mc-muted mc-grow">
        config.json changed on disk. Reload to take its version; your unsaved changes are lost.
      </span>
      <Button size="small" onClick={() => props.editor.reload()}>
        Reload
      </Button>
    </Card>
  </Show>
);

export const Actions = (props: { editor: Editor }) => {
  const busy = () => props.editor.status()._tag === "Busy";
  return (
    <Show when={props.editor.saved() !== null}>
      <div class="mc-actions">
        <Show when={props.editor.dirty()}>
          <span class="mc-small mc-muted">Unsaved changes</span>
        </Show>
        <Button icon="eye" busy={busy()} onClick={() => void props.editor.runPreview()}>
          Preview
        </Button>
        <Button
          variant="contrast"
          icon="check"
          busy={busy()}
          disabled={!props.editor.dirty()}
          onClick={() => void props.editor.save()}
        >
          Save
        </Button>
      </div>
    </Show>
  );
};

// The settings: when the daily run goes and what it includes, the folders and
// their rules, the apps, what is always kept, where each driver scans, how the window shows the disk and the advanced
// settings, all edited in the draft.
export const SettingsTab = (props: { editor: Editor; config: Config; home: string }) => (
  <>
    <div class="mc-schedule">
      <SettingsSection title="Schedule">
        <ScheduleRow kind="Run" />
        <ScheduleRow kind="Measure" />
      </SettingsSection>
    </div>
    <DailyRun editor={props.editor} config={props.config} />
    <FoldersTable editor={props.editor} config={props.config} home={props.home} />
    <AppsTable editor={props.editor} config={props.config} />
    <KeepLists editor={props.editor} config={props.config} home={props.home} />
    <ScanLists editor={props.editor} config={props.config} />
    <Display editor={props.editor} config={props.config} />
    <Advanced editor={props.editor} config={props.config} />
  </>
);
