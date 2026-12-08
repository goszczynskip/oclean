import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Plugin } from "@opencode/plugin/effect";
import { Effect, Option, Schema } from "effect";
import { type CliOptions, envWords } from "../cli.ts";

type SkillInfo = Parameters<Parameters<Plugin.Context["skill"]["transform"]>[0]>[0] extends {
  add(skill: infer S): void;
}
  ? S
  : never;

const frontMatter = /^---\n([\s\S]*?)\n---\n/;

// The front matter's lines are `key: value`; the description is a
// double-quoted string, which YAML and JSON read alike.
const FrontMatter = Schema.Struct({
  name: Schema.Literal("mac-cleanup"),
  description: Schema.fromJsonString(Schema.NonEmptyString),
});

const decodeFrontMatter = Schema.decodeUnknownOption(FrontMatter);

const fieldsOf = (head: string) =>
  Object.fromEntries(
    head.split("\n").map((line) => {
      const at = line.indexOf(": ");
      return at === -1 ? [line, ""] : [line.slice(0, at), line.slice(at + 2)];
    }),
  );

const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

// The skill from SKILL.md's text and the command that runs the CLI; none when
// its front matter is not the skill's.
export const skillOf = (source: string, command: ReadonlyArray<string>) => {
  const head = frontMatter.exec(source);
  const fields = decodeFrontMatter(fieldsOf(head?.[1] ?? ""));
  if (head === null || Option.isNone(fields)) return null;
  const run = command.map((part) => quote(part)).join(" ");
  return {
    description: fields.value.description,
    content: [
      `Run the cleanup CLI as \`${run}\`; where this text says \`cleanup\`, use that command.`,
      "",
      source.slice(head[0].length),
    ].join("\n"),
  };
};

const SKILL_FILE = "../../.agents/skills/mac-cleanup/SKILL.md";

const load = async (options: CliOptions) =>
  skillOf(await readFile(resolve(options.main, SKILL_FILE), "utf8"), [
    ...envWords(options),
    options.node,
    options.main,
  ]);

export const registerSkill = (ctx: Plugin.Context, options: CliOptions) =>
  Effect.gen(function* () {
    const found = yield* Effect.promise(() => load(options).catch(() => null));
    if (found === null) return;
    yield* ctx.skill.transform((editor) => {
      const skill = {
        id: "mac-cleanup",
        name: "mac-cleanup",
        description: found.description,
        path: "skill://mac-cleanup/SKILL.md",
        content: found.content,
      } as SkillInfo;
      if (editor.get("mac-cleanup") === undefined) editor.add(skill);
      else editor.update("mac-cleanup", (existing) => Object.assign(existing, skill));
    });
  });
