// Plain signals and Loads, not resources: reading a pending resource would suspend the whole settings
// page until the slowest request returns. An edit made elsewhere shows at once, unless the owner has a
// draft of their own, which it never overwrites.
import { createEffect, createMemo, createSignal, onMount, untrack } from "solid-js";
import type { Context } from "@opencode/plugin/gui";
import { type Config, Preview } from "../rpc.ts";
import { createLists, type Rpc, rpcOf } from "./appsState.ts";
import { watchChanges } from "./changes.ts";
import { untilDone } from "./jobs.ts";
import { pageShown } from "./visibility.ts";
import { failureOf } from "./load.ts";
import { createLoad } from "./loadState.ts";
import { messageOf } from "./words.ts";

export type Status =
  | { readonly _tag: "Idle" }
  | { readonly _tag: "Busy"; readonly what: string }
  | { readonly _tag: "Saved"; readonly path: string }
  | { readonly _tag: "Failed"; readonly message: string };

interface Loaded {
  readonly path: string;
  readonly home: string;
}

// Calls `changed` when config.json moved since the page first looked, as the
// window's changes feed says while the page shows.
const watchConfig = (client: Context["client"], changed: () => void) => {
  const changes = watchChanges(client, pageShown);
  let seen: number | null = null;
  createEffect(() => {
    const configAt = changes.configAt();
    if (configAt === null) return;
    if (seen !== null && configAt > seen) untrack(changed);
    seen = configAt;
  });
};

// The config as saved and the owner's draft of it. The file is a Load (loadState.ts): a failed read
// keeps what was read and says why; a save puts what it saved, so a read sent before it never
// brings the old file back.
const createConfig = (rpc: Rpc) => {
  // Known with a null config: there is no file yet, which shows the setup.
  const file = createLoad(() => rpc.config({}), "config.json");
  const [draft, setDraft] = createSignal<Config | null>(null);
  // config.json changed on disk while the owner had a draft.
  const [diskChanged, setDiskChanged] = createSignal(false);
  const loaded = createMemo((): Loaded | null => {
    const known = file.known();
    return known === undefined ? null : { path: known.path, home: known.home };
  });
  const saved = (): Config | null => file.known()?.config ?? null;
  // Reads the file and puts it in place of the draft; a failed read leaves
  // the draft as it is.
  const loadConfig = async () => {
    await file.refresh();
    const load = file.load();
    if (load._tag !== "Known" || load.failure !== null) return;
    setDraft(load.value.config);
    setDiskChanged(false);
  };
  const settle = (config: Config) => {
    const known = file.known();
    if (known !== undefined) file.put({ ...known, config });
    setDraft(config);
    setDiskChanged(false);
  };
  return {
    file: file.load,
    loaded,
    saved,
    draft,
    setDraft,
    diskChanged,
    setDiskChanged,
    loadConfig,
    settle,
  };
};

export const createEditor = (client: Context["client"]) => {
  const rpc = rpcOf(client);
  const [preview, setPreview] = createSignal<Preview | null>(null);
  const [status, setStatus] = createSignal<Status>({ _tag: "Idle" });
  const lists = createLists(rpc);
  const config = createConfig(rpc);
  const dirty = () => config.draft() !== config.saved();
  // The config, and what the server part remembers of the folders and apps:
  // opening the page runs nothing heavy.
  const load = () => config.loadConfig();

  onMount(() => {
    void load();
    lists
      .loadRemembered()
      .catch((error: unknown) => setStatus({ _tag: "Failed", message: messageOf(error) }));
  });

  // An edit elsewhere: taken at once over a clean page, offered over a draft.
  watchConfig(client, () => {
    if (status()._tag === "Busy") return;
    if (dirty()) config.setDiskChanged(true);
    else void load();
  });

  const edit = (change: (config: Config) => Config) => {
    const current = config.draft();
    if (current === null) return;
    config.setDraft(change(current));
    setPreview(null);
    setStatus({ _tag: "Idle" });
  };

  const attempt = async (
    what: string,
    value: Config | null,
    action: (c: Config) => Promise<void>,
  ) => {
    if (value === null) return;
    setStatus({ _tag: "Busy", what });
    try {
      await action(value);
    } catch (error) {
      setStatus({ _tag: "Failed", message: messageOf(error) });
    }
  };

  const runPreview = (value: Config | null = config.draft()) =>
    attempt("Previewing", value, async (c) => {
      setPreview(await untilDone(rpc, rpc.preview({ config: c }), Preview));
      setStatus({ _tag: "Idle" });
    });

  const save = (value: Config | null = config.draft()) =>
    attempt("Saving", value, async (c) => {
      const out = await rpc.save({ config: c });
      config.settle(c);
      setStatus({ _tag: "Saved", path: out.path });
    });

  return {
    ...lists,
    // The file as read: Unknown or Loading before, Failed when no read answered.
    file: config.file,
    // Why the last action, or the newest read of the file, failed.
    failure: (): string | null => {
      const now = status();
      return now._tag === "Failed" ? now.message : failureOf(config.file());
    },
    loaded: config.loaded,
    saved: config.saved,
    draft: config.draft,
    diskChanged: config.diskChanged,
    // Drops the draft for the config on disk.
    reload: () => void load(),
    dirty,
    edit,
    preview,
    status,
    runPreview,
    save,
  };
};

export type Editor = ReturnType<typeof createEditor>;
