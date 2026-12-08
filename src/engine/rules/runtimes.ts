// Never the installed versions themselves (the runtimes driver uses each manager's own command).
//
// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12, from lib/clean/dev.sh; the format and the
// selection are ours.
import { DriverId, OwnerKey, RuleId } from "../ids.ts";
import type { PathRule, RuleOwner } from "../rule.ts";

const runtimes = (key: string, label: string): RuleOwner => ({
  _tag: "Tool",
  driver: DriverId.make("runtimes"),
  key: OwnerKey.make(key),
  label,
});

export const runtimesRules: ReadonlyArray<PathRule> = [
  {
    id: RuleId.make("rustup-downloads"),
    owner: runtimes("rustupDownloads", "rustup downloads"),
    pattern: "~/.rustup/downloads",
    kind: "Downloads",
    regenerates: "Redownloaded",
    risk: "Low",
    guards: [{ _tag: "ToolNotRunning", names: ["rustup", "cargo", "rustc"] }],
    action: { _tag: "TrashContents" },
    source: "mole:lib/clean/dev.sh:1448",
  },
  {
    id: RuleId.make("pyenv-cache"),
    owner: runtimes("pyenvCache", "pyenv downloads"),
    pattern: "~/.pyenv/cache",
    kind: "Downloads",
    regenerates: "Redownloaded",
    risk: "Low",
    guards: [{ _tag: "ToolNotRunning", names: ["pyenv", "python-build"] }],
    action: { _tag: "TrashContents" },
    source: "mole:lib/clean/dev.sh:961",
  },
];
