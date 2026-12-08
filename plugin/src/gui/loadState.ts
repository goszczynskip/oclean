// A Load (load.ts) in a signal, for something the window reads from the server part again and
// again: each read is numbered, and an answer older than one already taken is dropped. Never
// suspends.
import { type Accessor, createMemo, createSignal } from "solid-js";
import { answer, ask, fail, type Load, type Loads, knownOf, sameJson, UNASKED } from "./load.ts";
import { reportError } from "./report.ts";
import { messageOf } from "./words.ts";

export interface LoadState<A> {
  readonly load: Accessor<Load<A>>;
  // The known value; undefined while none is (see `load` for why).
  readonly known: Accessor<A | undefined>;
  // Reads again; resolves once this read's answer was taken or dropped.
  readonly refresh: () => Promise<void>;
  // What the owner just did, or the server part answered to it, shown at
  // once: numbered as a request, so a read sent before it never undoes it.
  readonly put: (value: A) => void;
}

// `where` names the read in the diagnostics when it fails (report.ts).
export const createLoad = <A>(
  read: () => Promise<A>,
  where = "a read",
  same: (shown: A, read: A) => boolean = sameJson,
): LoadState<A> => {
  const [state, setState] = createSignal<Loads<A>>(UNASKED);
  const refresh = async () => {
    const asked = ask(state());
    setState(asked.state);
    try {
      const value = await read();
      setState(answer(state(), asked.seq, value, same));
    } catch (error) {
      reportError(where, error);
      setState(fail(state(), asked.seq, messageOf(error)));
    }
  };
  const load = createMemo(() => state().load);
  // A value read again unchanged is the same object: what is built from it is
  // not built again.
  const known = createMemo(() => knownOf(load()));
  const put = (value: A) => {
    const asked = ask(state());
    setState(answer(asked.state, asked.seq, value, same));
  };
  return { load, known, refresh, put };
};
