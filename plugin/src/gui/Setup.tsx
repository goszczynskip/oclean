import { createMemo, createSignal, For, Show } from "solid-js";
import type { Candidate } from "../rpc.ts";
import { Button, Select, SettingsRow, SettingsSection, Switch } from "./ui/host.tsx";
import { FOLDERS_PROMPT, ListPrompt } from "./ListPrompt.tsx";
import type { Editor } from "./editorState.ts";
import { firstConfig, type FolderRow, RULES, type Rule, toTilde } from "./model.ts";
import { planned } from "./words.ts";

interface Pick {
  readonly on: boolean;
  readonly rule: Rule;
}

const ROOT_RULES: ReadonlyArray<Rule> = ["archive", "clean"];

// OpenCode's worktrees belong to sessions: cleaned, never archived.
const defaultPick = (root: Candidate): Pick => ({
  on: root.repos > 0,
  rule: root.path.endsWith("/.local/share/opencode/worktree") ? "clean" : "archive",
});

const Intro = () => (
  <SettingsSection title="Get started">
    <SettingsRow
      title="What the daily cleanup does"
      description="It removes folders that can be rebuilt (node_modules, build output) from repositories idle for 30 days, runs git gc, and archives repositories idle for 90 days. Moving anything to the Trash always waits for your consent."
    />
    <SettingsRow
      title="Rather talk it through?"
      description="Ask the agent in any session to set up Mac cleanup; it asks about your folders and writes the same config."
    />
  </SettingsSection>
);

const RootRow = (props: {
  root: Candidate;
  home: string;
  pick: Pick;
  set: (pick: Pick) => void;
}) => (
  <SettingsRow
    title={
      <span class="mc-line">
        <span class="mc-mono mc-label">{toTilde(props.root.path, props.home)}</span>
        <span class="mc-meta">
          {props.root.repos} repos · {props.root.idle} idle
        </span>
      </span>
    }
  >
    <Select
      label={`Rule for ${props.root.path}`}
      disabled={!props.pick.on}
      options={ROOT_RULES.map((rule) => ({ value: rule, label: RULES[rule].label }))}
      value={props.pick.rule}
      onChange={(rule) => props.set({ ...props.pick, rule })}
    />
    <Switch
      label={`Include ${props.root.path}`}
      hideLabel
      checked={props.pick.on}
      onChange={(on) => props.set({ ...props.pick, on })}
    />
  </SettingsRow>
);

export const Setup = (props: { editor: Editor; home: string }) => {
  const [picks, setPicks] = createSignal<ReadonlyMap<string, Pick>>(new Map());
  const pickOf = (root: Candidate) => picks().get(root.path) ?? defaultPick(root);
  const setPick = (root: Candidate, pick: Pick) =>
    setPicks(new Map([...picks(), [root.path, pick]]));
  const config = createMemo(() => {
    const roots = props.editor.candidates() ?? [];
    const rows = roots.flatMap((root): ReadonlyArray<FolderRow> => {
      const pick = pickOf(root);
      return pick.on ? [{ path: toTilde(root.path, props.home), rule: pick.rule }] : [];
    });
    return rows.length === 0 ? null : firstConfig(rows);
  });
  const busy = () => props.editor.status()._tag === "Busy";
  return (
    <div class="mc-dense mc-screen">
      <Intro />
      <SettingsSection
        title="Where is your code?"
        footer={
          <Show when={props.editor.preview()}>
            {(preview) => <div class="mc-small mc-muted">{planned(preview())}</div>}
          </Show>
        }
      >
        <Show
          when={props.editor.candidates()}
          fallback={
            <SettingsRow
              title={
                <ListPrompt
                  listing={props.editor.folders()}
                  {...FOLDERS_PROMPT}
                  onList={() => void props.editor.loadCandidates()}
                />
              }
            />
          }
        >
          {(roots) => (
            <For each={roots()}>
              {(root) => (
                <RootRow
                  root={root}
                  home={props.home}
                  pick={pickOf(root)}
                  set={(pick) => setPick(root, pick)}
                />
              )}
            </For>
          )}
        </Show>
      </SettingsSection>
      <div class="mc-actions">
        <Button
          icon="eye"
          busy={busy()}
          disabled={config() === null}
          onClick={() => void props.editor.runPreview(config())}
        >
          Preview
        </Button>
        <Button
          variant="contrast"
          icon="check"
          busy={busy()}
          disabled={config() === null}
          onClick={() => void props.editor.save(config())}
        >
          Create config
        </Button>
      </div>
    </div>
  );
};
