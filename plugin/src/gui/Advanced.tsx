import { createSignal, For, Show } from "solid-js";
import type { Config } from "../rpc.ts";
import { Button, IconButton, SettingsRow, SettingsSection, TextInput } from "./ui/host.tsx";
import type { Editor } from "./editorState.ts";
import { withRepos } from "./model.ts";

// A threshold of its driver's section: how it reads and how a new value goes in.
interface Day {
  readonly title: string;
  readonly of: (config: Config) => number;
  readonly set: (config: Config, value: number) => Config;
}

const days: ReadonlyArray<Day> = [
  {
    title: "Remove rebuildable folders after (days idle)",
    of: (config) => config.repos.artifact_days,
    set: (config, value) => withRepos(config, () => ({ artifact_days: value })),
  },
  {
    title: "Archive repositories after (days idle)",
    of: (config) => config.repos.archive_days,
    set: (config, value) => withRepos(config, () => ({ archive_days: value })),
  },
  {
    title: "Propose removing worktrees after (days idle)",
    of: (config) => config.repos.worktree_days,
    set: (config, value) => withRepos(config, () => ({ worktree_days: value })),
  },
  {
    title: "Report apps not opened for (days)",
    of: (config) => config.apps.unused_days,
    set: (config, value) => ({ ...config, apps: { ...config.apps, unused_days: value } }),
  },
];

const DayRow = (props: { editor: Editor; config: Config; day: Day }) => (
  <SettingsRow title={props.day.title}>
    <TextInput
      label={props.day.title}
      value={String(props.day.of(props.config))}
      onInput={(text) => {
        const value = Math.trunc(Number(text));
        if (Number.isFinite(value) && value > 0) {
          props.editor.edit((config) => props.day.set(config, value));
        }
      }}
    />
  </SettingsRow>
);

const withNames = (config: Config, names: ReadonlyArray<string>): Config =>
  withRepos(config, (repos) => ({ delete: { ...repos.delete, names } }));

const Names = (props: { editor: Editor; config: Config }) => {
  const [typed, setTyped] = createSignal("");
  const add = () => {
    const name = typed().trim();
    if (name === "" || props.config.repos.delete.names.includes(name)) return;
    props.editor.edit((config) => withNames(config, [...config.repos.delete.names, name]));
    setTyped("");
  };
  return (
    <SettingsSection
      title="Trash when idle, by name"
      footer={
        <div class="mc-small mc-muted">
          Matched against a repository's folder name anywhere in the scanned folders.
        </div>
      }
    >
      <For each={props.config.repos.delete.names}>
        {(name) => (
          <SettingsRow title={<span class="mc-mono">{name}</span>}>
            <IconButton
              icon="outline-trash"
              size="small"
              label={`Remove ${name}`}
              onClick={() =>
                props.editor.edit((config) =>
                  withNames(
                    config,
                    config.repos.delete.names.filter((entry) => entry !== name),
                  ),
                )
              }
            />
          </SettingsRow>
        )}
      </For>
      <SettingsRow
        title={
          <TextInput
            label="Name pattern to add"
            placeholder="tmp-*"
            value={typed()}
            onInput={setTyped}
            onSubmit={add}
          />
        }
      >
        <Button size="small" icon="plus" disabled={typed().trim() === ""} onClick={add}>
          Add
        </Button>
      </SettingsRow>
    </SettingsSection>
  );
};

export const Advanced = (props: { editor: Editor; config: Config }) => {
  const [open, setOpen] = createSignal(false);
  return (
    <div class="mc-dense mc-screen">
      <div>
        <Button
          variant="ghost"
          icon={open() ? "chevron-down" : "chevron-right"}
          onClick={() => setOpen(!open())}
        >
          Advanced
        </Button>
      </div>
      <Show when={open()}>
        <SettingsSection title="Thresholds">
          <For each={days}>
            {(day) => <DayRow editor={props.editor} config={props.config} day={day} />}
          </For>
          <SettingsRow title="Archive folder">
            <TextInput
              label="Archive folder"
              value={props.config.repos.archive_dir}
              onInput={(text) =>
                props.editor.edit((config) => withRepos(config, () => ({ archive_dir: text })))
              }
            />
          </SettingsRow>
          <SettingsRow
            title="Session folder"
            description="Where each run's OpenCode session lives; outside your projects, so runs stay out of their lists."
          >
            <TextInput
              label="Session folder"
              value={props.config.session_dir ?? "~/.local/state/mac-cleanup"}
              onInput={(text) => props.editor.edit((config) => ({ ...config, session_dir: text }))}
            />
          </SettingsRow>
        </SettingsSection>
        <Names editor={props.editor} config={props.config} />
      </Show>
    </div>
  );
};
