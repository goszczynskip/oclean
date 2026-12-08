// Not a language model: a run's session starts with it, so the report is answered at once, without
// an LLM and its cost.
import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3StreamPart,
} from "@ai-sdk/provider";
import { Model, type Plugin, Provider } from "@opencode/plugin/effect";
import { Effect, Option, Schema } from "effect";

export const REVIEW_PROVIDER = "mac-cleanup";
export const REVIEW_MODEL = "review";
// OpenCode loads the provider's AI SDK package before the hooks below replace
// its model, so the provider names one OpenCode already uses.
const PACKAGE = "aisdk:@ai-sdk/openai-compatible";

// The run the session's latest report names, as `"run": "r3"`.
const runIn = (options: LanguageModelV3CallOptions) => {
  const text = JSON.stringify(options.prompt);
  const found = [...text.matchAll(/\\"run\\": ?\\"(r\d+)\\"/g)].at(-1);
  return found?.[1] ?? null;
};

// What the review model says: the block for the run, and, when the owner wrote
// something rather than the run reporting, how to talk about it.
const answer = (options: LanguageModelV3CallOptions) => {
  const block = [
    "```mac-cleanup",
    JSON.stringify({ view: "run", run: runIn(options) }),
    "```",
  ].join("\n");
  // The run's report carries the block; the owner's own words do not.
  const answered = options.prompt.findLastIndex((message) => message.role === "assistant");
  return JSON.stringify(options.prompt.slice(answered + 1)).includes("```mac-cleanup")
    ? block
    : `${block}\n\nThis session's model only shows the review. To talk about the run, pick a model below.`;
};

const usage = {
  inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0, reasoning: 0 },
};

const reviewModel: LanguageModelV3 = {
  specificationVersion: "v3",
  provider: REVIEW_PROVIDER,
  modelId: REVIEW_MODEL,
  supportedUrls: {},
  doGenerate: (options) =>
    Promise.resolve({
      content: [{ type: "text", text: answer(options) }],
      finishReason: { unified: "stop", raw: "stop" },
      usage,
      warnings: [],
    }),
  doStream: (options) => {
    const parts: ReadonlyArray<LanguageModelV3StreamPart> = [
      { type: "stream-start", warnings: [] },
      { type: "text-start", id: "review" },
      { type: "text-delta", id: "review", delta: answer(options) },
      { type: "text-end", id: "review" },
      { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
    ];
    const stream = new ReadableStream<LanguageModelV3StreamPart>({
      start: (controller) => {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    });
    return Promise.resolve({ stream });
  },
};

const review = () => reviewModel;

// The provider and its one model, checked against OpenCode's own schemas
// before they are registered: a provider that fails them breaks every
// session's model list, so a failing one is left out.
const definitions = Effect.gen(function* () {
  const providerID = Provider.ID.make(REVIEW_PROVIDER);
  const empty = yield* Schema.encodeEffect(Provider.Info)(Provider.Info.empty(providerID));
  const info = yield* Schema.decodeEffect(Provider.Info)({
    ...empty,
    name: "Mac cleanup",
    activation: "enabled",
    package: PACKAGE,
  });
  const model = yield* Schema.decodeEffect(Model.Info)({
    ...(yield* Schema.encodeEffect(Model.Info)(
      Model.Info.default(providerID, Model.ID.make(REVIEW_MODEL)),
    )),
    name: "Review (no AI)",
    // An old release date: Desktop's model picker lists only models released
    // in the last six months (or without a date) unless the owner shows them,
    // so the review model stays out of it. Run sessions are created with it.
    time: { released: Date.UTC(2020, 0, 1) },
  });
  return { info, models: [model] };
});

export const registerReviewModel = (ctx: Plugin.Context) =>
  Effect.gen(function* () {
    const checked = yield* definitions.pipe(
      Effect.tapError((error) =>
        Effect.logWarning("mac-cleanup: review model left out", error.message),
      ),
      Effect.option,
    );
    if (Option.isNone(checked)) return;
    yield* ctx.provider.transform((editor) => editor.add(checked.value));
    yield* ctx.aisdk.hook("sdk", (input) =>
      Effect.sync(() => {
        if (input.model.providerID !== REVIEW_PROVIDER) return;
        input.sdk = Object.assign(review, {
          languageModel: review,
          chatModel: review,
          chat: review,
        });
      }),
    );
    yield* ctx.aisdk.hook("language", (input) =>
      Effect.sync(() => {
        if (input.model.providerID === REVIEW_PROVIDER) input.language = reviewModel;
      }),
    );
  });
