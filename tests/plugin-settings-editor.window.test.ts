// The settings page's config: placeholders until it is read, the reason when the read fails (the
// draft and what was read stay), and a save that a slower read sent before it never undoes.
// Driven through createEditor on Solid's browser build.
import assert from "node:assert/strict";
import { createRoot } from "solid-js";
import { describe, test } from "vitest";
import { createEditor } from "../plugin/src/gui/editorState.ts";
import { settle } from "./support/oracle/fakeServer.ts";

type Answer = { resolve: (value: unknown) => void; reject: (error: Error) => void };

const configOf = (folder: string) => ({ global: { folder } });

// A server part whose config reads wait until the test answers them.
const serverOf = () => {
  const reads: Array<Answer> = [];
  const client = {
    rpc: () => ({
      config: () =>
        new Promise((resolve, reject) => {
          reads.push({ resolve, reject });
        }),
      save: () => Promise.resolve({ path: "/c.json", revision: 2 }),
      remembered: () => Promise.resolve({ candidates: null, apps: null }),
      changed: () => Promise.resolve({ at: 1, configAt: 1 }),
    }),
  };
  return { client, reads };
};

// The owner's edit: another folder.
const TO_B = () => configOf("b") as never;

const fileOf = (folder: string) => ({ path: "/c.json", home: "/h", config: configOf(folder) });

describe("the settings page's config", () => {
  test("before the first answer nothing is known; a failed read is Failed with why", async () => {
    const server = serverOf();
    await createRoot(async (dispose: () => void) => {
      const editor = createEditor(server.client as never);
      await settle();
      assert.equal(editor.file()._tag, "Loading");
      assert.equal(editor.loaded(), null);
      server.reads.shift()?.reject(new Error("timed out"));
      await settle();
      assert.equal(editor.file()._tag, "Failed");
      assert.equal(editor.failure(), "timed out");
      editor.reload();
      await settle();
      server.reads.shift()?.resolve(fileOf("a"));
      await settle();
      assert.equal(editor.failure(), null);
      assert.deepEqual(editor.draft(), configOf("a"));
      dispose();
    });
  });

  test("a read sent before a save answers after it: the saved config stays", async () => {
    const server = serverOf();
    await createRoot(async (dispose: () => void) => {
      const editor = createEditor(server.client as never);
      await settle();
      server.reads.shift()?.resolve(fileOf("a"));
      await settle();
      editor.reload();
      await settle();
      editor.edit(TO_B);
      await editor.save();
      server.reads.shift()?.resolve(fileOf("a"));
      await settle();
      assert.deepEqual(editor.saved(), configOf("b"));
      assert.equal(editor.dirty(), false);
      dispose();
    });
  });
});
