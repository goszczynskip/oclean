// cleanup skips a version whose newest is not installed: upgrading first lets it go.
import { join } from "node:path";
import { Effect, Option } from "effect";
import { AbsolutePath } from "../../../domain/primitives.ts";
import type { OwnerRef } from "../../claim.ts";
import { Host } from "../../host.ts";
import { notice } from "../shared/proposals.ts";
import { autoremoveNames, multiVersion } from "./output.ts";

const listed = (names: ReadonlyArray<string>) =>
  names.length <= 8
    ? names.join(", ")
    : `${names.slice(0, 8).join(", ")} and ${names.length - 8} more`;

const autoremove = (owner: OwnerRef, prefix: AbsolutePath) =>
  Effect.gen(function* () {
    const said = yield* (yield* Host).run(["brew", "autoremove", "-n"]).pipe(Effect.option);
    const names = Option.isSome(said) ? autoremoveNames(said.value) : [];
    if (names.length === 0) return [];
    return [
      notice({
        owner,
        target: prefix,
        detail: "autoremove",
        risk: "Medium",
        hint: `\`brew autoremove\` would remove ${listed(names)}: installed as dependencies and needed by no formula. Run it yourself if you do not use them directly.`,
        facts: { formulae: [...names] },
      }),
    ];
  });

// A formula's versions in the Cellar.
const versionsIn = (cellar: AbsolutePath, formula: string) =>
  Effect.gen(function* () {
    const names = yield* (yield* Host).list(AbsolutePath.make(join(cellar, formula)));
    return [formula, names.filter((name) => !name.startsWith("."))] as const;
  });

const versions = (owner: OwnerRef, prefix: AbsolutePath) =>
  Effect.gen(function* () {
    const cellar = AbsolutePath.make(join(prefix, "Cellar"));
    const formulae = yield* (yield* Host).list(cellar);
    const found = yield* Effect.forEach(formulae, (formula) => versionsIn(cellar, formula));
    const several = multiVersion(found);
    if (several.length === 0) return [];
    return [
      notice({
        owner,
        target: cellar,
        detail: "versions",
        hint: `${several.length} formulae keep several versions (${listed(several.map(([name]) => name))}); \`brew upgrade\` and then \`brew cleanup\` keep only the newest.`,
        facts: { formulae: several.map(([name, kept]) => ({ name, versions: [...kept] })) },
      }),
    ];
  });

export const brewReports = (owner: OwnerRef, prefix: AbsolutePath) =>
  Effect.gen(function* () {
    return [...(yield* autoremove(owner, prefix)), ...(yield* versions(owner, prefix))];
  });
