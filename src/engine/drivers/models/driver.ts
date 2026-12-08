// With the ollama command, `ollama rm` frees the blobs no other model has; the rest of ~/.ollama is
// never touched. With Ollama.app but not the command: reported.
import { Effect, Schema } from "effect";
import { type AbsolutePath, BundleId, Bytes, EpochSeconds } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import type { Claim } from "../../claim.ts";
import type { Driver, DriverEnv, FactsSchema, OwnedView, SurveyContext } from "../../driver.ts";
import { decodeFactsOption, executeEffect, verifyWith } from "../../effects.ts";
import { Host } from "../../host.ts";
import { ActionKind } from "../../ids.ts";
import { Report, RuleFacts } from "../../ruleActions.ts";
import { claimOf, entriesOf, owner, homeOf, under } from "../shared/claims.ts";
import { notProtected, proposalOf, reportOf, trashOf } from "../shared/proposals.ts";
import { partClaims, partsGraph } from "../shared/parts.ts";
import { stillAsPlanned } from "../shared/recheck.ts";
import { literalRuleClaims, ruleProposal } from "../shared/ruleClaims.ts";
import { hubClaims, hubProposals, TrashCachedRepo } from "./huggingface.ts";
import { leftovers, ollamaApp, TrashLeftoverData, TrashLeftoverModels } from "./leftover.ts";
import { manifestsIn, modelName, ownBlobBytes } from "./ollama.ts";
import { identityOf } from "../manifest.ts";

const IDENTITY = identityOf("models");
const ID = IDENTITY.id;
const OLLAMA = owner(ID, "ollama", "Ollama models");
const LM_STUDIO = owner(ID, "lmstudio", "LM Studio models");
// The same owner as the Hugging Face cache's path rule (rules/models.ts).
const HUGGING_FACE = owner(ID, "huggingface", "Hugging Face models");

const RemoveModel = ActionKind.make("RemoveModel");
const TrashModel = ActionKind.make("TrashModel");
const ModelNotice = ActionKind.make("ModelNotice");
const ModelFacts = Schema.Struct({ model: Schema.String });
const LeftoverFacts = Schema.Struct({ models: Schema.Array(Schema.String) });
const PlannedFacts = Schema.Struct({ plannedAt: EpochSeconds });

const LM_STUDIO_IDS = [BundleId.make("ai.elementlabs.lmstudio")];

const ollamaRoot = (home: AbsolutePath) => homeOf("OLLAMA_MODELS", under(home, ".ollama/models"));
const lmStudioRoots = (home: AbsolutePath) => [
  under(home, ".lmstudio/models"),
  under(home, ".cache/lm-studio/models"),
];

const lmStudioClaims = (root: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    if (!(yield* host.exists(root))) return [];
    const publishers = yield* entriesOf(root);
    const models = yield* Effect.forEach(publishers, (publisher) => entriesOf(publisher));
    const evidence = { _tag: "Name", name: "LM Studio", source: root } as const;
    return [
      claimOf({ path: root, owner: LM_STUDIO, evidence, facet: "Models" }),
      ...models.flat().map((path) => claimOf({ path, owner: LM_STUDIO, evidence, facet: "Model" })),
    ];
  });

const ollamaEvidence = (source: AbsolutePath) =>
  ({ _tag: "Name", name: "Ollama", source }) as const;

// Ollama's models folder and ~/.ollama around it, where they are.
const ollamaClaims = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const root = yield* ollamaRoot(home);
    const data = under(home, ".ollama");
    const claims: Array<Claim> = [];
    if (yield* host.exists(root)) {
      claims.push(
        claimOf({ path: root, owner: OLLAMA, evidence: ollamaEvidence(root), facet: "Models" }),
      );
    }
    if (yield* host.exists(data)) {
      claims.push(
        claimOf({ path: data, owner: OLLAMA, evidence: ollamaEvidence(data), facet: "Data" }),
      );
    }
    return claims;
  });

const discover = (context: SurveyContext) =>
  Effect.gen(function* () {
    const lmStudio = yield* Effect.forEach(lmStudioRoots(context.home), lmStudioClaims);
    return [
      ...partClaims([
        ...(yield* ollamaClaims(context.home)),
        ...lmStudio.flat(),
        ...(yield* hubClaims(HUGGING_FACE, context.home)),
      ]),
      ...(yield* literalRuleClaims(context, ID)),
    ];
  });

const removeModels = (root: AbsolutePath) =>
  Effect.gen(function* () {
    const manifests = yield* manifestsIn(root);
    const own = ownBlobBytes(manifests);
    return manifests.map((manifest) => {
      const model = modelName(manifest.segments);
      return proposalOf({
        owner: OLLAMA,
        kind: RemoveModel,
        target: manifest.path,
        effect: { _tag: "ToolCommand", argv: ["ollama", "rm", model], cwd: null },
        frees: { _tag: "Known", bytes: Bytes.make(own.get(manifest.path) ?? 0) },
        facts: { model },
        guards: [notProtected(manifest.path), { _tag: "ToolAvailable", tool: "ollama" }],
        risk: "Medium",
        regenerates: "Redownloaded",
        why: `Ollama model ${model}: removed with ollama rm (Ollama must be running); ollama pull downloads it again.`,
        due: false,
      });
    });
  });

const ollamaProposals = (owned: OwnedView, context: SurveyContext) =>
  Effect.gen(function* () {
    const models = owned.claims.find((one) => one.claim.facet === "Models");
    if (yield* (yield* Host).onPath("ollama")) {
      return models === undefined ? [] : yield* removeModels(models.claim.path);
    }
    if (yield* ollamaApp(context.home)) {
      const why =
        "Ollama.app is installed but its ollama command is not on PATH: remove models in Ollama.";
      const target = models?.claim.path ?? owned.claims[0]?.claim.path;
      if (target === undefined) return [];
      return [reportOf({ owner: OLLAMA, kind: ModelNotice, target, facts: {}, why })];
    }
    return yield* leftovers(owned, context, context.now);
  });

const lmStudioProposals = (owned: OwnedView, context: SurveyContext) =>
  owned.claims
    .filter((one) => one.claim.facet === "Model")
    .map((one) =>
      trashOf(one, {
        owner: LM_STUDIO,
        kind: TrashModel,
        facts: { plannedAt: context.now },
        guards: [
          notProtected(one.claim.path),
          {
            _tag: "ProcessNotRunning",
            bundleIds: LM_STUDIO_IDS,
            names: ["LM Studio", "lms"],
            bundlePaths: [],
          },
          { _tag: "NoOpenHandles", paths: [one.claim.path] },
          { _tag: "NotModifiedSince", paths: [one.claim.path], since: context.now },
        ],
        risk: "Medium",
        regenerates: "Redownloaded",
        mode: { mode: "Default", preselect: false },
        due: false,
        why: `LM Studio model ${one.claim.path.split("/").slice(-2).join("/")}: LM Studio downloads it again when needed.`,
      }),
    );

// The Hugging Face cache's repositories, or what its path rule reports when
// it holds none.
const huggingFaceProposals = (owned: OwnedView, context: SurveyContext) =>
  Effect.gen(function* () {
    const repos = hubProposals(owned, context.now);
    if (repos.length > 0) return repos;
    const reported = yield* Effect.forEach(owned.claims, (one) =>
      ruleProposal(one, owned, context, ID),
    );
    return reported.filter((proposal) => proposal !== null);
  });

const propose = (
  owned: OwnedView,
  context: SurveyContext,
): Effect.Effect<ReadonlyArray<ActionProposal>, never, DriverEnv> => {
  if (owned.owner.key === OLLAMA.key) return ollamaProposals(owned, context);
  if (owned.owner.key === LM_STUDIO.key) return Effect.succeed(lmStudioProposals(owned, context));
  if (owned.owner.key === HUGGING_FACE.key) return huggingFaceProposals(owned, context);
  return Effect.forEach(owned.claims, (one) => ruleProposal(one, owned, context, ID)).pipe(
    Effect.map((found) => found.filter((proposal) => proposal !== null)),
  );
};

// An Ollama model's node is named by the model, not its manifest's tag.
const modelLabel = (action: ActionProposal) => {
  const facts = decodeFactsOption(action, ModelFacts);
  return action.kind === RemoveModel && facts._tag === "Some" ? facts.value.model : null;
};

const isLeftover = (action: ActionProposal) =>
  action.kind === TrashLeftoverModels || action.kind === TrashLeftoverData;

const recheck = (action: ActionProposal) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const ollama = yield* host.onPath("ollama");
    if (action.kind === RemoveModel) {
      if (!ollama) return "ollama is not installed now";
      return (yield* host.exists(action.targets[0])) ? null : "it is already gone";
    }
    if (isLeftover(action) && (ollama || (yield* ollamaApp(host.home)))) {
      return "Ollama is installed again";
    }
    return yield* stillAsPlanned(action);
  });

export const modelsDriver: Driver = {
  ...IDENTITY,
  platforms: ["darwin", "linux"],
  actions: new Map<ActionKind, FactsSchema>([
    [RemoveModel, ModelFacts],
    [TrashLeftoverModels, LeftoverFacts],
    [TrashLeftoverData, PlannedFacts],
    [TrashModel, PlannedFacts],
    [TrashCachedRepo, PlannedFacts],
    [ModelNotice, Schema.Struct({})],
    [Report, RuleFacts],
  ]),
  availability: Effect.succeed({ _tag: "Available", version: "built-in" }),
  discover,
  propose,
  graph: partsGraph(propose, modelLabel),
  verify: (action, context) => verifyWith(action, context, recheck(action)),
  execute: (action) => executeEffect(ID, action),
};
