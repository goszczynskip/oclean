// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12, from lib/clean/dev.sh; the format and the
// selection are ours.
import { DriverId, OwnerKey, RuleId } from "../ids.ts";
import type { PathRule } from "../rule.ts";

export const dockerRules: ReadonlyArray<PathRule> = [
  {
    id: RuleId.make("docker-buildx-cache"),
    owner: {
      _tag: "Tool",
      driver: DriverId.make("docker"),
      key: OwnerKey.make("buildxCache"),
      label: "Docker BuildX cache",
    },
    pattern: "~/.docker/buildx/cache",
    kind: "Cache",
    regenerates: "Rebuilt",
    risk: "Low",
    guards: [{ _tag: "ToolNotRunning", names: ["docker", "docker-buildx", "buildkitd"] }],
    action: { _tag: "TrashContents" },
    source: "mole:lib/clean/dev.sh:1700",
  },
  {
    id: RuleId.make("lima-download-cache"),
    owner: {
      _tag: "Tool",
      driver: DriverId.make("docker"),
      key: OwnerKey.make("limaDownloads"),
      label: "Lima downloads",
    },
    // VM images Lima (and so Colima) downloaded; each VM has its own disk.
    pattern: "~/Library/Caches/lima/download/by-url-sha256",
    kind: "Downloads",
    regenerates: "Redownloaded",
    risk: "Low",
    guards: [{ _tag: "ToolNotRunning", names: ["limactl", "colima"] }],
    action: { _tag: "TrashContents" },
    source: "mole:lib/clean/user.sh:2624",
  },
];
