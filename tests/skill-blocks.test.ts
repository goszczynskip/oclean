// The mac-cleanup skill as a session gets it: every ```mac-cleanup block it
// shows is one the plugin renders, the description is the file's own front
// matter (the one the repository's agents see too), and the CLI is named as
// the command that runs it here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "vitest";
import { Option } from "effect";
import { decodeBlock } from "../plugin/src/blocks.ts";
import { prBlock } from "../plugin/src/server/prCommands.ts";
import { skillOf } from "../plugin/src/server/skill.ts";

const SOURCE = readFileSync(
  new URL("../.agents/skills/mac-cleanup/SKILL.md", import.meta.url),
  "utf8",
);

// The bodies of the fences opened by ```mac-cleanup, in order.
const blocksOf = (text: string) => {
  const found: Array<string> = [];
  let open: Array<string> | null = null;
  for (const line of text.split("\n")) {
    if (open === null) {
      if (line === "```mac-cleanup") open = [];
    } else if (line === "```") {
      found.push(open.join("\n"));
      open = null;
    } else open.push(line);
  }
  return found;
};

describe("the skill's blocks", () => {
  test("every block it shows decodes as one the plugin renders, each view once", () => {
    const blocks = blocksOf(SOURCE);
    const views = blocks.map((body) => {
      const block = decodeBlock(body);
      assert.ok(Option.isSome(block), body);
      return block.value.view;
    });
    assert.deepEqual(views.toSorted(), ["pr", "run", "settings"]);
  });

  test("a misspelt block does not decode", () => {
    assert.ok(Option.isNone(decodeBlock('{"veiw": "settings"}')));
    assert.ok(Option.isNone(decodeBlock('{"view": "runs", "run": null}')));
  });

  test("the block cleanup_pr gives is one the plugin renders", () => {
    const [body] = blocksOf(prBlock("ses_1"));
    assert.deepEqual(decodeBlock(body), Option.some({ view: "pr", session: "ses_1" }));
  });
});

describe("the skill a session gets", () => {
  const skill = skillOf(SOURCE, ["env", "OCLEAN_HOME=/tmp/h o", "/bin/node", "/x/src/main.ts"]);

  test("its description is the front matter's, its text the body after it", () => {
    assert.ok(skill !== null);
    const head = SOURCE.slice(0, SOURCE.indexOf("\n---\n", 4));
    assert.ok(head.includes(`description: ${JSON.stringify(skill.description)}`));
    assert.ok(!skill.content.includes("\n---\n"));
    assert.ok(skill.content.includes("# Mac cleanup"));
  });

  test("it names the CLI as the command that runs it here, quoted for a shell", () => {
    assert.ok(
      skill?.content.startsWith(
        "Run the cleanup CLI as `'env' 'OCLEAN_HOME=/tmp/h o' '/bin/node' '/x/src/main.ts'`",
      ),
    );
  });

  test("a file whose front matter is not the skill's gives none", () => {
    assert.equal(skillOf("# Mac cleanup\n", ["node"]), null);
    assert.equal(skillOf('---\nname: other\ndescription: "x"\n---\nbody', ["node"]), null);
    assert.equal(skillOf("---\nname: mac-cleanup\ndescription: x\n---\nbody", ["node"]), null);
  });
});
