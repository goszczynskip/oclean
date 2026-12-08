// Apps are known by bundle id, never by name. The switch edits apps.keep for an app config.json
// keeps (saved with Save); otherwise it puts a hold on the app or takes it off, at once.
import { createSignal, For, Show } from "solid-js";
import type { AppView, Config } from "../rpc.ts";
import { Button, IconButton, SettingsRow, SettingsSection, Switch } from "./ui/host.tsx";
import { APPS_PROMPT, ListPrompt } from "./ListPrompt.tsx";
import type { Editor } from "./editorState.ts";
import { type AppKeep, appKeepOf, keptElsewhere, shownApps, withConfigKeptApp } from "./model.ts";
import { ago, day, human, nowSeconds } from "./words.ts";
import { AppIcon, Badge } from "./ui/Bits.tsx";
import { Spinner } from "./ui/Placeholder.tsx";

const Icon = (props: { app: AppView }) => (
  <AppIcon src={props.app.icon === null ? null : `data:image/png;base64,${props.app.icon}`} />
);

const used = (app: AppView, now: number) =>
  app.lastUsed === null ? "never seen used" : `used ${ago(app.lastUsed, now)}`;

const keptLabel = (keep: AppKeep) => {
  if (keep._tag === "Config") return "Kept in config.json";
  if (keep._tag === "None") return "";
  return keep.until === null ? "Kept for good" : `Kept until ${day(keep.until)}`;
};

// What flipping the switch does, by how the app is kept now.
const toggle = (editor: Editor, app: AppView, keep: AppKeep) => {
  if (keep._tag === "Config") {
    editor.edit((config) => withConfigKeptApp(config, app.bundleId, false));
  } else if (keep._tag === "Hold") {
    void editor.releaseApp(app.bundleId);
  } else if (app.kept?._tag === "Config") {
    // Saved in apps.keep, taken out of the draft: put it back.
    editor.edit((config) => withConfigKeptApp(config, app.bundleId, true));
  } else {
    void editor.keepApp(app);
  }
};

const Row = (props: { editor: Editor; config: Config; app: AppView; now: number }) => {
  const keep = () => appKeepOf(props.config, props.app);
  return (
    <SettingsRow
      title={
        <span class="mc-line" title={props.app.bundleId}>
          <Icon app={props.app} />
          <span class="mc-label">{props.app.name}</span>
          <span class="mc-meta">
            {human(props.app.bytes)} · {used(props.app, props.now)} · {props.app.bundleId}
          </span>
          <Show when={props.app.unused}>
            <Badge>unused</Badge>
          </Show>
        </span>
      }
    >
      <Show when={props.editor.holding(props.app.bundleId)}>
        <Spinner />
      </Show>
      <span class="mc-meta">{keptLabel(keep())}</span>
      <Switch
        label="Keep"
        checked={keep()._tag !== "None"}
        disabled={props.editor.holding(props.app.bundleId)}
        onChange={() => toggle(props.editor, props.app, keep())}
      />
    </SettingsRow>
  );
};

// Bundle ids config.json keeps that are not installed, each removable.
const Elsewhere = (props: { editor: Editor; config: Config; apps: ReadonlyArray<AppView> }) => (
  <For each={keptElsewhere(props.config, props.apps)}>
    {(bundleId) => (
      <SettingsRow
        title={<span class="mc-mono">{bundleId}</span>}
        description="Kept in config.json, not installed"
      >
        <IconButton
          icon="outline-trash"
          size="small"
          label={`Remove ${bundleId}`}
          onClick={() => props.editor.edit((config) => withConfigKeptApp(config, bundleId, false))}
        />
      </SettingsRow>
    )}
  </For>
);

const Footer = (props: {
  editor: Editor;
  config: Config;
  count: number;
  all: boolean;
  toggle: () => void;
}) => (
  <div class="mc-line mc-line-wrap">
    <span class="mc-small mc-muted mc-grow">
      Unused: not opened for {props.config.apps.unused_days} days. A run proposes them for the Trash
      and waits for your decision. Kept apps are never proposed; keeping one here takes effect at
      once.
      <Show when={props.editor.holdError()}>
        {(message) => <span class="mc-small mc-danger"> {message()}</span>}
      </Show>
    </span>
    <Button size="small" variant="ghost" onClick={() => props.toggle()}>
      {props.all ? "Show unused and kept only" : `Show all ${props.count} apps`}
    </Button>
  </div>
);

const Measuring = (props: { editor: Editor }) => (
  <SettingsRow
    title={
      <ListPrompt
        listing={props.editor.installed()}
        {...APPS_PROMPT}
        onList={() => void props.editor.loadApps()}
      />
    }
  />
);

export const AppsTable = (props: { editor: Editor; config: Config }) => {
  const [all, setAll] = createSignal(false);
  const now = nowSeconds();
  return (
    <div class="mc-dense">
      <SettingsSection
        title="Apps"
        footer={
          <Show when={props.editor.apps()}>
            {(apps) => (
              <Footer
                editor={props.editor}
                config={props.config}
                count={apps().length}
                all={all()}
                toggle={() => setAll(!all())}
              />
            )}
          </Show>
        }
      >
        <Show when={props.editor.apps()} fallback={<Measuring editor={props.editor} />}>
          {(apps) => (
            <>
              <For each={shownApps(props.config, apps(), all())}>
                {(app) => <Row editor={props.editor} config={props.config} app={app} now={now} />}
              </For>
              <Elsewhere editor={props.editor} config={props.config} apps={apps()} />
            </>
          )}
        </Show>
      </SettingsSection>
    </div>
  );
};
