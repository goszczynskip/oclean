// Loaded without the driver (drivers/manifest.ts).
import { Option, Schema } from "effect";
import { branchKey, type KeepHook } from "../../../domain/keepTarget.ts";
import { AbsolutePath } from "../../../domain/primitives.ts";

const BranchFacts = Schema.Struct({ branch: Schema.String });
// Removing build products acts on several folders of one repository: its root.
const RootFacts = Schema.Struct({ root: AbsolutePath });

const BRANCH_KINDS: ReadonlySet<string> = new Set(["DeleteLocalBranch", "DeleteRemoteBranch"]);

export const repoKeep: KeepHook = (subject, spec) => {
  if (!BRANCH_KINDS.has(spec.kind)) {
    const root = Schema.decodeUnknownOption(RootFacts)(spec.facts);
    const path = Option.match(root, { onNone: () => subject, onSome: (found) => found.root });
    return { _tag: "Repo", path };
  }
  return Option.match(Schema.decodeUnknownOption(BranchFacts)(spec.facts), {
    onNone: () => null,
    onSome: ({ branch }) => ({
      _tag: "Keyed",
      kind: "Branch",
      key: branchKey(subject, branch),
      label: branch,
    }),
  });
};
