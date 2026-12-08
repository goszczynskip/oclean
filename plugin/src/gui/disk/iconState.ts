// The bundles not asked yet go in one call (the server part asks the CLI once for all it has not
// cached); a server part that cannot say (an older one) is asked no more. Never suspends: a signal
// holds them.
import type { Context } from "@opencode/plugin/gui";
import { createSignal } from "solid-js";
import { GENERIC_APP } from "../ui/icons.ts";
import { nextRpcOf } from "./contract.ts";

export const createIcons = (client: Context["client"]) => {
  const rpc = nextRpcOf(client);
  const [icons, setIcons] = createSignal<ReadonlyMap<string, string>>(new Map());
  const asked = new Set<string>();
  let unsupported = false;

  const want = async (bundles: ReadonlyArray<string>) => {
    const missing = bundles.filter((bundle) => !asked.has(bundle));
    if (unsupported || missing.length === 0) return;
    for (const bundle of missing) asked.add(bundle);
    try {
      const found = await rpc.appIcons({ bundlePaths: missing });
      const shown = new Map(icons());
      for (const one of found)
        if (one.png !== null) shown.set(one.bundlePath, `data:image/png;base64,${one.png}`);
      setIcons(shown);
    } catch {
      unsupported = true;
    }
  };

  return {
    iconOf: (bundle: string | null) =>
      bundle === null ? GENERIC_APP : (icons().get(bundle) ?? GENERIC_APP),
    want: (bundles: ReadonlyArray<string>) => void want(bundles),
  };
};

export type Icons = ReturnType<typeof createIcons>;
