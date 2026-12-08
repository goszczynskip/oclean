// Deeper actions never run in the daily run. The disk display below is config.json's too.
import { For } from "solid-js";
import type { Config } from "../rpc.ts";
import { diskStripOf } from "../configView.ts";
import { SettingsRow, SettingsSection, Switch } from "./ui/host.tsx";
import type { Editor } from "./editorState.ts";

type SourceKey =
  | "merged_prs"
  | "docker"
  | "simulators"
  | "caches"
  | "devtools"
  | "packages"
  | "runtimes"
  | "models";

// What config.json means without the key (the CLI's DEFAULT_SOURCES).
const DEFAULTS: Record<SourceKey, boolean> = {
  merged_prs: true,
  docker: false,
  simulators: false,
  caches: false,
  devtools: false,
  packages: false,
  runtimes: false,
  models: false,
};

// One switch per config.json source, which is how the CLI lets a run plan a
// driver's actions (its src/engine/switches.ts): named by the categories and
// drivers it covers.
const SOURCES: ReadonlyArray<{ key: SourceKey; title: string; description: string }> = [
  {
    key: "merged_prs",
    title: "Merged pull requests",
    description: "Worktrees and branches whose pull request was merged.",
  },
  {
    key: "caches",
    title: "Apps, Apple data, Homebrew and developer tool data",
    description:
      "Apps' caches and what uninstalled apps left (idle for 30 days), Homebrew's " +
      "downloads, logs and temporary files, and developer tools' own data.",
  },
  {
    key: "packages",
    title: "Package managers",
    description:
      "pnpm store prune, and npm's, uv's, pip's and others' caches, with their own commands.",
  },
  {
    key: "devtools",
    title: "Developer tools & Xcode",
    description: "DerivedData, device support files no paired device runs, simulator caches.",
  },
  {
    key: "simulators",
    title: "Simulators",
    description: "Simulators shut down and unused for long, or whose runtime is gone.",
  },
  {
    key: "docker",
    title: "Containers & VMs",
    description:
      "Docker and other engines: dangling and old unused images, old build cache. Never volumes.",
  },
  {
    key: "runtimes",
    title: "Runtimes",
    description: "Node, Rust and Python versions not in use, uninstalled with nvm, rustup, pyenv.",
  },
  {
    key: "models",
    title: "AI models",
    description: "Ollama models, removed with ollama rm.",
  },
];

// What the daily run never does, whatever is switched on.
export const DEEPER_NOTE =
  "The daily run takes only each item's default action (clear caches, prune, erase). " +
  "Deeper ones (uninstall, delete a VM, remove what was ignored by git) wait for your " +
  "choice in the Disk panel.";

export const includedDaily = (config: Config, key: SourceKey) =>
  config.sources?.[key] ?? DEFAULTS[key];

const withSource = (config: Config, key: SourceKey, on: boolean): Config => ({
  ...config,
  sources: { ...config.sources, [key]: on },
});

export const DailyRun = (props: { editor: Editor; config: Config }) => (
  <SettingsSection
    title="Daily run"
    footer={<span class="mc-small mc-muted mc-wrap">{DEEPER_NOTE}</span>}
  >
    <For each={SOURCES}>
      {(source) => (
        <SettingsRow title={source.title} description={source.description}>
          <Switch
            label="Include in the daily run"
            checked={includedDaily(props.config, source.key)}
            onChange={(on) => props.editor.edit((config) => withSource(config, source.key, on))}
          />
        </SettingsRow>
      )}
    </For>
  </SettingsSection>
);

// config.json `disk_strip`, in the draft like every other setting.
export const Display = (props: { editor: Editor; config: Config }) => (
  <SettingsSection title="Display">
    <SettingsRow
      title="Show disk status in the bottom bar"
      description="Free space and what a cleanup could reclaim; a click opens the Disk panel."
    >
      <Switch
        label="Show disk status in the bottom bar"
        hideLabel
        checked={diskStripOf(props.config)}
        onChange={(on) => props.editor.edit((config) => ({ ...config, disk_strip: on }))}
      />
    </SettingsRow>
  </SettingsSection>
);
