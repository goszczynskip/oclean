// A browser's own ~/Library/Caches/<bundle id> needs no rule: appFootprint claims it by bundle id.
//
// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12. Paths and guards come from Mole's
// lib/clean/user.sh; the format and the selection are ours.
import type { PathRule } from "../rule.ts";
import { appRules } from "./apps-build.ts";
import { app } from "./build.ts";

const chrome = "~/Library/Application Support/Google/Chrome";
const arc = "~/Library/Application Support/Arc";
const brave = "~/Library/Application Support/BraveSoftware/Brave-Browser";

export const browserRules: ReadonlyArray<PathRule> = [
  ...appRules(app("com.google.Chrome", "Google Chrome"), [
    ["chrome-cache", "~/Library/Caches/Google/Chrome", "user.sh:2142"],
    ["chrome-app-cache", `${chrome}/*/Application Cache`, "user.sh:841"],
    ["chrome-code-cache", `${chrome}/*/Code Cache`, "user.sh:843"],
    ["chrome-gpu-cache", `${chrome}/*/GPUCache`, "user.sh:845"],
    ["chrome-dawn-cache", `${chrome}/*/DawnCache`, "user.sh:847"],
    ["chrome-gr-shader-cache", `${chrome}/*/GrShaderCache`, "user.sh:849"],
    ["chrome-graphite-dawn-cache", `${chrome}/*/GraphiteDawnCache`, "user.sh:851"],
    ["chrome-component-crx-cache", `${chrome}/component_crx_cache`, "user.sh:853"],
    ["chrome-shader-cache", `${chrome}/ShaderCache`, "user.sh:855"],
    ["chrome-root-gr-shader-cache", `${chrome}/GrShaderCache`, "user.sh:857"],
    ["chrome-root-graphite-cache", `${chrome}/GraphiteDawnCache`, "user.sh:859"],
    ["chrome-crash-reports", `${chrome}/Crashpad/completed`, "user.sh:861", "Logs"],
    // Chrome's on-device model (~4 GB), downloaded again when Chrome needs it.
    [
      "chrome-on-device-model",
      `${chrome}/OptGuideOnDeviceModel`,
      "user.sh:863",
      "Cache",
      "Redownloaded",
    ],
    [
      "chrome-on-device-classifier",
      `${chrome}/OptGuideOnDeviceClassifierModel`,
      "user.sh:865",
      "Cache",
      "Redownloaded",
    ],
    [
      "chrome-optimization-models",
      `${chrome}/optimization_guide_model_store`,
      "user.sh:867",
      "Cache",
      "Redownloaded",
    ],
  ]),
  ...appRules(app("org.mozilla.firefox", "Firefox"), [
    ["firefox-cache", "~/Library/Caches/Firefox", "user.sh:872"],
    [
      "firefox-profile-cache",
      "~/Library/Application Support/Firefox/Profiles/*/cache2",
      "user.sh:874",
    ],
  ]),
  ...appRules(app("company.thebrowser.Browser", "Arc"), [
    ["arc-code-cache", `${arc}/User Data/*/Code Cache`, "user.sh:2205"],
    ["arc-gpu-cache", `${arc}/User Data/*/GPUCache`, "user.sh:2206"],
    ["arc-dawn-cache", `${arc}/User Data/*/DawnCache`, "user.sh:2207"],
    ["arc-legacy-code-cache", `${arc}/*/Code Cache`, "user.sh:2196"],
    ["arc-legacy-gpu-cache", `${arc}/*/GPUCache`, "user.sh:2197"],
  ]),
  ...appRules(app("com.brave.Browser", "Brave Browser"), [
    ["brave-cache", "~/Library/Caches/BraveSoftware/Brave-Browser", "user.sh:2267"],
    ["brave-code-cache", `${brave}/*/Code Cache`, "user.sh:2276"],
    ["brave-gpu-cache", `${brave}/*/GPUCache`, "user.sh:2277"],
    ["brave-dawn-cache", `${brave}/*/DawnCache`, "user.sh:2278"],
  ]),
  ...appRules(app("com.vivaldi.Vivaldi", "Vivaldi"), [
    ["vivaldi-code-cache", "~/Library/Application Support/Vivaldi/*/Code Cache", "user.sh:2334"],
  ]),
  // Zen's name is too short to claim its folders by name.
  ...appRules(app("app.zen-browser.zen", "Zen"), [
    ["zen-cache", "~/Library/Caches/zen", "user.sh:2352"],
  ]),
  ...appRules(app("company.thebrowser.dia", "Dia"), [
    ["dia-http-cache", "~/Library/Caches/Dia/User Data/*/Cache", "user.sh:2244"],
    ["dia-code-cache", "~/Library/Caches/Dia/User Data/*/Code Cache", "user.sh:2245"],
  ]),
];
