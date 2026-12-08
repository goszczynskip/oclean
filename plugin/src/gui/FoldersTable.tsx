import { createSignal, For, Show } from "solid-js";
import type { Config } from "../rpc.ts";
import { Button, IconButton, Select, SettingsRow, SettingsSection, TextInput } from "./ui/host.tsx";
import { FOLDERS_PROMPT, ListPrompt } from "./ListPrompt.tsx";
import type { Editor } from "./editorState.ts";
import {
  type Found,
  foundAt,
  foundFolders,
  type FolderRow,
  isPath,
  RULES,
  type Rule,
  rulesFor,
  suggestions,
  withRow,
  withRule,
  withoutRow,
  folderRows,
} from "./model.ts";

const ruleOptions = (rules: ReadonlyArray<Rule>) =>
  rules.map((rule) => ({ value: rule, label: RULES[rule].label }));

const counted = (found: Found | undefined) =>
  found === undefined ? "" : `${found.repos} repos · ${found.idle} idle`;

const Row = (props: {
  editor: Editor;
  row: FolderRow;
  found: ReadonlyArray<Found>;
  home: string;
}) => (
  <SettingsRow
    title={
      <span class="mc-line">
        <span class="mc-mono mc-label">{props.row.path}</span>
        <span class="mc-meta">{counted(foundAt(props.row.path, props.found, props.home))}</span>
      </span>
    }
  >
    <Select
      label={`Rule for ${props.row.path}`}
      options={ruleOptions(rulesFor(props.row.path))}
      value={props.row.rule}
      onChange={(rule) => props.editor.edit((config) => withRule(config, props.row, rule))}
    />
    <IconButton
      icon="outline-trash"
      size="small"
      label={`Remove ${props.row.path}`}
      onClick={() => props.editor.edit((config) => withoutRow(config, props.row))}
    />
  </SettingsRow>
);

const AddRow = (props: { editor: Editor }) => {
  const [path, setPath] = createSignal("");
  const [rule, setRule] = createSignal<Rule>("trash");
  const valid = () => isPath(path().trim()) && rulesFor(path().trim()).includes(rule());
  const add = () => {
    if (!valid()) return;
    props.editor.edit((config) => withRow(config, { path: path(), rule: rule() }));
    setPath("");
  };
  return (
    <SettingsRow
      title={
        <TextInput
          label="Folder to add"
          placeholder="~/Workspace/old/**"
          value={path()}
          invalid={path() !== "" && !valid()}
          onInput={setPath}
          onSubmit={add}
          class="mc-grow"
        />
      }
    >
      <Select
        label="Rule for the new folder"
        options={ruleOptions(rulesFor(path()))}
        value={rule()}
        onChange={setRule}
      />
      <Button size="small" icon="plus" disabled={!valid()} onClick={add}>
        Add
      </Button>
    </SettingsRow>
  );
};

const FoundRow = (props: {
  editor: Editor;
  config: Config;
  found: ReadonlyArray<Found> | null;
  home: string;
}) => (
  <SettingsRow
    title={
      <Show
        when={props.found}
        fallback={
          <ListPrompt
            listing={props.editor.folders()}
            {...FOLDERS_PROMPT}
            onList={() => void props.editor.loadCandidates()}
          />
        }
      >
        {(found) => (
          <span class="mc-meta">
            {suggestions(props.config, found(), props.home).length} more folders with repositories
            in your home folder
          </span>
        )}
      </Show>
    }
  >
    <Select
      label="Add a folder found in your home folder"
      placeholder="Add a found folder…"
      disabled={props.found === null}
      options={suggestions(props.config, props.found ?? [], props.home).map((s) => ({
        value: s.path,
        label: s.label,
      }))}
      value={undefined}
      onChange={(path) => {
        const picked = suggestions(props.config, props.found ?? [], props.home).find(
          (s) => s.path === path,
        );
        if (picked !== undefined) props.editor.edit((config) => withRow(config, picked));
      }}
    />
  </SettingsRow>
);

export const FoldersTable = (props: { editor: Editor; config: Config; home: string }) => {
  const found = () => {
    const candidates = props.editor.candidates();
    return candidates === null ? null : foundFolders(candidates);
  };
  return (
    <div class="mc-dense">
      <SettingsSection
        title="Folders"
        footer={
          <div class="mc-small mc-muted">
            <b>Clean & archive</b> and <b>Clean only</b> are the folders searched for repositories.{" "}
            <b>Trash when idle</b> and <b>Never touch</b> are rules for repositories inside them;{" "}
            <code>**</code> matches any depth.
          </div>
        }
      >
        <For each={folderRows(props.config)}>
          {(row) => <Row editor={props.editor} row={row} found={found() ?? []} home={props.home} />}
        </For>
        <AddRow editor={props.editor} />
        <FoundRow editor={props.editor} config={props.config} found={found()} home={props.home} />
      </SettingsSection>
    </div>
  );
};
