// Old versions and the rest of the cache are brew's own `brew cleanup` (drivers/homebrew), as Mole
// runs it.
//
// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12: lib/clean/dev.sh (downloads; api/ and
// bootsnap/ are kept, as Mole keeps them) and lib/clean/brew.sh (service
// logs). The format and the selection are ours.
import type { ItemRule } from "../drivers/shared/items.ts";
import { DriverId, OwnerKey, RuleId } from "../ids.ts";
import type { PathRule } from "../rule.ts";

const owner = {
  _tag: "Tool",
  driver: DriverId.make("homebrew"),
  key: OwnerKey.make("homebrew"),
  label: "Homebrew",
} as const;

export const homebrewRules: ReadonlyArray<PathRule> = [
  {
    id: RuleId.make("homebrew-downloads"),
    owner,
    pattern: "~/Library/Caches/Homebrew/downloads",
    kind: "Downloads",
    regenerates: "Redownloaded",
    risk: "Low",
    // An *.incomplete download in flight is held open by brew.
    guards: [{ _tag: "ToolNotRunning", names: ["brew"] }, { _tag: "NoOpenHandles" }],
    action: { _tag: "TrashContents" },
    source: "mole:lib/clean/dev.sh:6475",
  },
];

// The item rules at a prefix (`brew --prefix`: /opt/homebrew on Apple
// silicon, /usr/local on Intel).
export const homebrewItems = (prefix: string): ReadonlyArray<ItemRule> => [
  {
    id: RuleId.make("homebrew-service-logs"),
    owner,
    pattern: `${prefix}/var/log/*.log*`,
    kind: "Logs",
    // Logs: the services write new ones; nothing the owner needs is lost.
    regenerates: "Rebuilt",
    risk: "Low",
    guards: [{ _tag: "NoOpenHandles" }],
    idleMinutes: 7 * 1440,
    source: "mole:lib/clean/brew.sh:678",
  },
];
