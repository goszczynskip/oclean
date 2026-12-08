// Mole reviews these and never cleans them (its whitelist keeps ~/.ollama/models; LM Studio's models
// and the Hugging Face cache are "review only").
//
// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12, from lib/clean/user.sh; the format and the
// selection are ours.
import { DriverId, OwnerKey, RuleId } from "../ids.ts";
import type { PathRule } from "../rule.ts";

export const modelsRules: ReadonlyArray<PathRule> = [
  {
    id: RuleId.make("huggingface-hub"),
    owner: {
      _tag: "Tool",
      driver: DriverId.make("models"),
      key: OwnerKey.make("huggingface"),
      label: "Hugging Face models",
    },
    pattern: "~/.cache/huggingface/hub",
    kind: "Downloads",
    regenerates: "Redownloaded",
    risk: "Medium",
    guards: [],
    action: {
      _tag: "ReportOnly",
      hint: "Remove models you no longer use with `hf cache delete` (or huggingface-cli delete-cache).",
    },
    source: "mole:lib/clean/user.sh:3515",
  },
];
