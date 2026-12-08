// The installed package's code, in dist/ (`pnpm build`, run by `npm pack` and `npm publish`): Node
// does not strip types under node_modules, so the published package ships JavaScript, not src/.
//   dist/cli.js                the CLI (`oclean`), every module bundled but better-sqlite3
//   dist/server.js             the plugin's server part, which runs the CLI beside it
//   dist/gui-experimental.cjs  the plugin's window part (plugin/vite.config.ts)
//   dist/evict.swift           read by the CLI next to itself (engine/macos/cloudEvictor.ts)
// The migrations (drizzle/) and the skill (.agents/skills/) ship as they are, found from the
// package's folder (src/system/ownFiles.ts).
import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { build } from "esbuild";

const ROOT = resolve(import.meta.dirname, "..");
const DIST = join(ROOT, "dist");

const manifest = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as {
  readonly dependencies: Readonly<Record<string, string>>;
  readonly peerDependencies: Readonly<Record<string, string>>;
};

const importsOf = (names: Readonly<Record<string, string>>) =>
  Object.keys(names).flatMap((name) => [name, `${name}/*`]);

// What stays an import. The CLI runs in Node and bundles everything but its
// dependencies (better-sqlite3, native, installed beside it). The server part
// runs in OpenCode, which hands every plugin its own effect and
// @opencode/plugin (the peer dependencies, never installed): a bundled copy
// would be another effect, whose schemas the host's do not know.
const CLI_EXTERNAL = importsOf(manifest.dependencies);
const SERVER_EXTERNAL = [...CLI_EXTERNAL, ...importsOf(manifest.peerDependencies)];

// The bundled CommonJS modules call require(), which an ES module has not.
const requireShim = [
  'import { createRequire as __ocleanRequire } from "node:module";',
  "const require = __ocleanRequire(import.meta.url);",
].join("\n");

const bundle = (entry: string, out: string, external: ReadonlyArray<string>, banner: string) =>
  build({
    entryPoints: [join(ROOT, entry)],
    outfile: join(DIST, out),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    external: [...external],
    banner: { js: banner },
    legalComments: "linked",
    logLevel: "warning",
  });

await rm(DIST, { recursive: true, force: true });
await mkdir(DIST, { recursive: true });
await bundle("src/main.ts", "cli.js", CLI_EXTERNAL, `#!/usr/bin/env node\n${requireShim}`);
await chmod(join(DIST, "cli.js"), 0o755);
await bundle("plugin/src/server.ts", "server.js", SERVER_EXTERNAL, requireShim);
await copyFile(join(ROOT, "src/engine/macos/evict.swift"), join(DIST, "evict.swift"));
execFileSync("pnpm", ["build:plugin"], { cwd: ROOT, stdio: "inherit" });
await copyFile(join(ROOT, "plugin/dist/gui-experimental.cjs"), join(DIST, "gui-experimental.cjs"));
