// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12. Paths, guards and regeneration semantics come
// from Mole's lib/clean/*.sh; the format and the selection are ours.
import { cloudRules } from "./cloud.ts";
import { dockerRules } from "./docker.ts";
import { xcodeRules } from "./xcode.ts";
import { homebrewRules } from "./homebrew.ts";
import { appleDataRules } from "./appleData.ts";
import { systemRules } from "./system.ts";
import { reposRules } from "./repos.ts";
import { packageManagersRules } from "./packageManagers.ts";
import { runtimesRules } from "./runtimes.ts";
import { modelsRules } from "./models.ts";
import { devToolDataRules } from "./devToolData.ts";
import { appsRules } from "./apps.ts";
import type { PathRule } from "../rule.ts";

export const pathRules: ReadonlyArray<PathRule> = [
  ...cloudRules,
  ...dockerRules,
  ...xcodeRules,
  ...homebrewRules,
  ...appleDataRules,
  ...systemRules,
  ...reposRules,
  ...packageManagersRules,
  ...runtimesRules,
  ...modelsRules,
  ...devToolDataRules,
  ...appsRules,
];
