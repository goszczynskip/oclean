// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12. Paths, guards and regeneration semantics come
// from Mole's lib/clean/dev.sh and lib/clean/app_caches.sh; the format and the
// selection are ours. Left out on purpose: ~/.aws/cli/cache (temporary
// credentials: removing it signs the owner out) and ~/.sonar (may hold
// tokens).
import type { ItemRule } from "../drivers/shared/items.ts";
import { DriverId, OwnerKey, RuleId } from "../ids.ts";
import type { GuardTemplate, PathRule } from "../rule.ts";

const DRIVER = DriverId.make("devToolData");

const owner = (key: string, label: string) =>
  ({ _tag: "Tool", driver: DRIVER, key: OwnerKey.make(key), label }) as const;

interface Spec {
  readonly id: string;
  readonly key: string;
  readonly label: string;
  readonly pattern: string;
  readonly source: string;
  readonly kind?: PathRule["kind"];
  readonly guards?: ReadonlyArray<GuardTemplate>;
}

const rule = (spec: Spec): PathRule => ({
  id: RuleId.make(spec.id),
  owner: owner(spec.key, spec.label),
  pattern: spec.pattern,
  kind: spec.kind ?? "Cache",
  // Logs are written again as the tool runs; nothing the owner needs is lost.
  regenerates: spec.kind === "Logs" ? "Rebuilt" : "Redownloaded",
  risk: "Low",
  guards: spec.guards ?? [],
  action: { _tag: "TrashContents" },
  source: `mole:${spec.source}`,
});

const APP_CACHES = "lib/clean/app_caches.sh";
const DEV = "lib/clean/dev.sh";

// Editors' rules: the driver adds the editor-not-running guard (its app
// bundle), which a rule's templates cannot name.
const editors: ReadonlyArray<PathRule> = [
  rule({
    id: "vscode-logs",
    key: "vscode",
    label: "VS Code",
    pattern: "~/Library/Application Support/Code/logs",
    source: `${APP_CACHES}:623`,
    kind: "Logs",
  }),
  rule({
    id: "vscode-extension-downloads",
    key: "vscode",
    label: "VS Code",
    pattern: "~/Library/Application Support/Code/CachedExtensionVSIXs",
    source: `${APP_CACHES}:625`,
    kind: "Downloads",
  }),
  rule({
    id: "cursor-extension-downloads",
    key: "cursor",
    label: "Cursor",
    pattern: "~/Library/Application Support/Cursor/CachedExtensionVSIXs",
    source: `${APP_CACHES}:626`,
    kind: "Downloads",
  }),
];

const tools: ReadonlyArray<PathRule> = [
  rule({
    id: "jetbrains-logs",
    key: "jetbrains",
    label: "JetBrains IDEs",
    pattern: "~/Library/Logs/JetBrains",
    source: `${DEV}:3525`,
    kind: "Logs",
  }),
  rule({
    id: "android-studio-cache",
    key: "androidStudio",
    label: "Android Studio",
    pattern: "~/Library/Caches/Google/AndroidStudio*",
    source: `${DEV}:3269`,
  }),
  rule({
    id: "gcloud-logs",
    key: "gcloud",
    label: "Google Cloud CLI",
    pattern: "~/.config/gcloud/logs",
    source: `${DEV}:1717`,
    kind: "Logs",
  }),
  rule({
    id: "azure-logs",
    key: "azure",
    label: "Azure CLI",
    pattern: "~/.azure/logs",
    source: `${DEV}:1718`,
    kind: "Logs",
  }),
  rule({
    id: "kube-cache",
    key: "kubectl",
    label: "kubectl",
    pattern: "~/.kube/cache",
    source: `${DEV}:1714`,
  }),
  rule({
    id: "expo-go",
    key: "expo",
    label: "Expo",
    pattern: "~/.expo/expo-go",
    source: `${DEV}:3282`,
  }),
  rule({
    id: "expo-caches",
    key: "expo",
    label: "Expo",
    pattern: "~/.expo/*-cache",
    source: `${DEV}:3283`,
  }),
  rule({
    id: "oh-my-zsh-cache",
    key: "ohMyZsh",
    label: "Oh My Zsh",
    pattern: "~/.oh-my-zsh/cache",
    source: `${DEV}:6376`,
  }),
  rule({
    id: "grafana-cache",
    key: "grafana",
    label: "Grafana",
    pattern: "~/.grafana/cache",
    source: `${DEV}:4482`,
  }),
  rule({
    id: "github-cache",
    key: "github",
    label: "GitHub tools",
    pattern: "~/.github/cache",
    source: `${DEV}:4487`,
  }),
  rule({
    id: "circleci-cache",
    key: "circleci",
    label: "CircleCI CLI",
    pattern: "~/.circleci/cache",
    source: `${DEV}:4488`,
  }),
  rule({
    id: "opencode-cache",
    key: "opencode",
    label: "OpenCode",
    pattern: "~/.cache/opencode",
    source: `${DEV}:6331`,
    guards: [{ _tag: "ToolNotRunning", names: ["opencode", "opencode-cli", "OpenCode"] }],
  }),
];

export const devToolDataRules: ReadonlyArray<PathRule> = [...editors, ...tools];

// Codex's runtime downloads that never finished installing: a day old and
// with no Codex running, they are leftovers (the active runtime is
// codex-primary-runtime).
export const devToolDataItems: ReadonlyArray<ItemRule> = [
  {
    id: RuleId.make("codex-runtime-staging"),
    owner: owner("codex", "Codex"),
    pattern: "~/.cache/codex-runtimes/codex-runtime-install-*",
    kind: "Temp",
    regenerates: "Redownloaded",
    risk: "Low",
    guards: [{ _tag: "ToolNotRunning", names: ["codex", "Codex", "ChatGPT"] }],
    idleMinutes: 1440,
    source: `mole:${DEV}:5580`,
  },
];
