// The server part as a window store sees it, with every answer scheduled by the history: each
// call to a held method waits until the history answers it (or fails it), in whatever order the
// history picks, so answers arrive out of order, late, or failing. Other methods answer at once.
// What was asked and answered is told in order, for the model to replay.

export interface Held {
  readonly method: string;
  // The call's number among calls of its family (methods that share one numbering).
  readonly seq: number;
  readonly answer: (value: unknown) => void;
  readonly fail: (message: string) => void;
}

export type ServerEvent =
  | { readonly k: "asked"; readonly method: string; readonly seq: number }
  | {
      readonly k: "answered";
      readonly method: string;
      readonly seq: number;
      readonly ok: boolean;
      readonly value: unknown;
    };

export interface FakeServer {
  readonly client: { readonly rpc: () => Record<string, (input: unknown) => Promise<unknown>> };
  // The calls not answered yet, oldest first.
  readonly held: () => ReadonlyArray<Held>;
}

export const makeFakeServer = (options: {
  // Each held method's family: methods of one family share one numbering.
  readonly families: Readonly<Record<string, string>>;
  readonly instant: Readonly<Record<string, () => unknown>>;
  readonly tell: (event: ServerEvent) => void;
}): FakeServer => {
  const counts = new Map<string, number>();
  const held: Array<Held> = [];
  const method = (name: string) => (_input: unknown) => {
    const instant = options.instant[name];
    if (instant !== undefined) return Promise.resolve(instant());
    const family = options.families[name] ?? name;
    const seq = (counts.get(family) ?? 0) + 1;
    counts.set(family, seq);
    options.tell({ k: "asked", method: name, seq });
    return new Promise<unknown>((resolve, reject) => {
      const settle = (ok: boolean, value: unknown) => {
        held.splice(held.indexOf(entry), 1);
        options.tell({ k: "answered", method: name, seq, ok, value });
      };
      const entry: Held = {
        method: name,
        seq,
        answer: (value) => {
          settle(true, value);
          resolve(value);
        },
        fail: (message) => {
          settle(false, message);
          reject(new Error(message));
        },
      };
      held.push(entry);
    });
  };
  const names = [...Object.keys(options.families), ...Object.keys(options.instant)];
  const methods = Object.fromEntries(names.map((name) => [name, method(name)]));
  return { client: { rpc: () => methods }, held: () => [...held] };
};

// Lets every continuation of what was just answered run (promise chains,
// Solid's effects), on the oracle's clock.
export const settle = async () => {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
};
