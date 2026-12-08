// Each rule enforces an engineering standard that had only been written down; their cases are in
// tests/lint-rules.test.ts.
import { definePlugin } from "@oxlint/plugins";
import { factsDecodedOnce } from "./factsDecodedOnce.ts";
import { jsonParseDecoded } from "./jsonParseDecoded.ts";
import { noClassSelector } from "./noClassSelector.ts";
import { noGlobRegex } from "./noGlobRegex.ts";
import { noPanelLoader } from "./noPanelLoader.ts";
import { provideOnlyInRoot } from "./provideOnlyInRoot.ts";
import { pureModule } from "./pureModule.ts";
import { throwOnlyInAttempt } from "./throwOnlyInAttempt.ts";

export default definePlugin({
  meta: { name: "local" },
  rules: {
    "facts-decoded-once": factsDecodedOnce,
    "json-parse-decoded": jsonParseDecoded,
    "no-class-selector": noClassSelector,
    "no-glob-regex": noGlobRegex,
    "no-panel-loader": noPanelLoader,
    "provide-only-in-root": provideOnlyInRoot,
    "pure-module": pureModule,
    "throw-only-in-attempt": throwOnlyInAttempt,
  },
});
