// Ignoring keeps the owner (its driver's keep list in config.json, through the server part) and
// shows at once; refused, it is taken back, with a toast. Stop keeping takes the entry out.
import type { Context } from "@opencode/plugin/gui";
import { createSignal, onCleanup } from "solid-js";
import type { MeasureItem } from "../../rpc.ts";
import { messageOf } from "../words.ts";
import { nextRpcOf } from "./contract.ts";
import {
  dismiss,
  expire,
  forget,
  keep,
  keptAs,
  type KeptHere,
  keptNow,
  NO_KEEPS,
  TOAST_MS,
  unkeep,
} from "./keepModel.ts";

export interface KeepPorts {
  readonly client: Context["client"];
  readonly failed: (title: string, message: string) => void;
}

export const createKeeps = (ports: KeepPorts) => {
  const rpc = nextRpcOf(ports.client);
  const [state, setState] = createSignal(NO_KEEPS);
  const timers = new Set<ReturnType<typeof setTimeout>>();
  onCleanup(() => {
    for (const timer of timers) clearTimeout(timer);
  });
  const later = () => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      setState(expire(state(), Date.now()));
    }, TOAST_MS + 50);
    timers.add(timer);
  };
  const add = (owner: KeptHere) => {
    setState(keep(state(), owner, Date.now()));
    later();
    rpc
      .ignoreOwner({ key: owner.key })
      .then((lists) => {
        const entry = lists.find((one) => one.key === owner.key);
        setState(entry === undefined ? state() : keptAs(state(), owner.key, entry.reason));
        return entry;
      })
      .catch((error: unknown) => {
        setState(forget(state(), owner.key));
        ports.failed(`${owner.label} was not kept`, messageOf(error));
      });
  };
  const remove = (owner: KeptHere) => {
    setState(unkeep(state(), owner.key));
    rpc.unignoreOwner({ key: owner.key }).catch((error: unknown) => {
      setState(forget(state(), owner.key));
      ports.failed(`${owner.label} is still kept`, messageOf(error));
    });
  };
  return {
    keptOf: (item: MeasureItem) => keptNow(state(), item),
    toast: () => state().toast,
    ignore: add,
    unignore: remove,
    undo: () => {
      const toast = state().toast;
      if (toast !== null) remove({ key: toast.key, label: toast.label });
    },
    dismiss: () => setState(dismiss(state())),
  };
};

export type Keeps = ReturnType<typeof createKeeps>;
