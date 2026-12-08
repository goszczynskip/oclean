// What the window knows of something the server part answers, and how an answer changes it. Every
// view reads one of these, never a bare value whose `undefined`, `null` or `[]` could mean "not read
// yet", "the read failed" or "there is nothing" alike: only Known says what there is, and a Known
// value stays while it is read again or a read fails. Answers carry the number of the request
// they answer; one older than an answer already taken is dropped, so a slow reply never puts back
// what a newer one replaced. Plain functions, no Solid: loadState.ts holds them in a signal.
// Laws: tests/oracles/loads.oracle.test.ts (LS1–LS5)

export type Load<A> =
  // Not asked for yet.
  | { readonly _tag: "Unknown" }
  // Asked for; nothing answered yet.
  | { readonly _tag: "Loading" }
  // Every answer so far failed; this is the newest one's reason. `refreshing`: asked again.
  | { readonly _tag: "Failed"; readonly message: string; readonly refreshing: boolean }
  // What the newest answer taken said. `refreshing`: a newer request is out; `failure`: the
  // newest answer failed, so the value may be old.
  | {
      readonly _tag: "Known";
      readonly value: A;
      readonly refreshing: boolean;
      readonly failure: string | null;
    };

export interface Loads<A> {
  readonly load: Load<A>;
  // The newest request's number, and the newest answered request's: an answer
  // numbered at most `applied` is older than what is shown.
  readonly asked: number;
  readonly applied: number;
}

export const UNASKED: Loads<never> = { load: { _tag: "Unknown" }, asked: 0, applied: 0 };

// Whether two answers say the same: they came as JSON, so their JSON is the whole of what they say.
export const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// A request goes out: its number, and the state while it is out.
export const ask = <A>(state: Loads<A>): { readonly state: Loads<A>; readonly seq: number } => {
  const seq = state.asked + 1;
  const load = state.load;
  // A failure stays shown while it is tried again: the view does not blink.
  const next: Load<A> =
    load._tag === "Known" || load._tag === "Failed"
      ? { ...load, refreshing: true }
      : { _tag: "Loading" };
  return { state: { ...state, load: next, asked: seq }, seq };
};

// Request `seq` answered `value`. An answer that says what is shown keeps the
// value shown, so nothing built from it is built again.
export const answer = <A>(
  state: Loads<A>,
  seq: number,
  value: A,
  same: (shown: A, read: A) => boolean = sameJson,
): Loads<A> => {
  if (seq <= state.applied) return state;
  const shown = state.load;
  const kept = shown._tag === "Known" && same(shown.value, value) ? shown.value : value;
  return {
    ...state,
    applied: seq,
    load: { _tag: "Known", value: kept, refreshing: seq < state.asked, failure: null },
  };
};

// Request `seq` failed: a Known value stays, with why it may be old.
export const fail = <A>(state: Loads<A>, seq: number, message: string): Loads<A> => {
  if (seq <= state.applied) return state;
  const shown = state.load;
  const load: Load<A> =
    shown._tag === "Known"
      ? { ...shown, refreshing: seq < state.asked, failure: message }
      : { _tag: "Failed", message, refreshing: seq < state.asked };
  return { ...state, applied: seq, load };
};

// The value, when one is known.
export const knownOf = <A>(load: Load<A>): A | undefined =>
  load._tag === "Known" ? load.value : undefined;

// Why the newest read failed, whether a value is known or not.
export const failureOf = (load: Load<unknown>): string | null => {
  if (load._tag === "Failed") return load.message;
  return load._tag === "Known" ? load.failure : null;
};

// Nothing is known yet: a view shows placeholders, never "nothing".
export const isPending = (load: Load<unknown>) =>
  load._tag === "Unknown" || load._tag === "Loading";
