// `pnpm release`, run by release.yml's `publish` job (RELEASING.md): `changeset publish`, then npm's
// `latest` moved to the version this run published, so the bare name `@goszczu/oclean` installs it.
// Changesets refuses `--tag` in pre mode ("Releasing under custom tag is not allowed in pre mode!",
// the first release, 2026-12-08), and publishes a version under pre.json's tag (`alpha`) unless
// every version already on npm is an alpha. So `changeset publish` never gets a tag, and `latest`
// is moved here, only for a version this run published and only when it is not there yet: the move
// needs `npm dist-tag` (with OIDC, npm >= MIN_NPM and the trusted publisher's "Allow npm dist-tag").
// The changesets action reads the tags it creates (CHANGESETS_OUTPUT, passed through).
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const PUBLISH = ["exec", "changeset", "publish"] as const;
export const MIN_NPM = [11, 21] as const;

// What `npm view <name>@<version> version --json` said: the version when it is on npm, nothing
// (exit 0) when the package is but the version is not, E404 when the package is not.
export interface Viewed {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

// Whether the version is on npm; null when npm could not tell.
export const onNpm = (version: string, viewed: Viewed): boolean | null => {
  if (viewed.status === 0) {
    const said = viewed.stdout.trim();
    return said === "" ? false : said === JSON.stringify(version) || said === version;
  }
  return /\bE404\b/u.test(viewed.stdout + viewed.stderr) ? false : null;
};

export const npmIsRecent = (said: string): boolean => {
  const [major = 0, minor = 0] = said.trim().split(".").map(Number);
  return major > MIN_NPM[0] || (major === MIN_NPM[0] && minor >= MIN_NPM[1]);
};

// The npm command that moves `latest`, or null when nothing should move: the version was on npm
// before this run (an earlier run published it), or `latest` already names it.
export const latestMove = (given: {
  readonly name: string;
  readonly version: string;
  readonly wasOnNpm: boolean;
  readonly latest: string | null;
}): ReadonlyArray<string> | null =>
  given.wasOnNpm || given.latest === given.version
    ? null
    : ["dist-tag", "add", `${given.name}@${given.version}`, "latest"];

const npm = (args: ReadonlyArray<string>): Viewed => {
  const ran = spawnSync("npm", args, { encoding: "utf8" });
  return { status: ran.status, stdout: ran.stdout ?? "", stderr: ran.stderr ?? "" };
};

const fail = (message: string): never => {
  console.error(`release: ${message}`);
  process.exit(1);
};

const release = () => {
  const { name, version } = JSON.parse(
    readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8"),
  ) as { readonly name: string; readonly version: string };
  const npmVersion = execFileSync("npm", ["--version"], { encoding: "utf8" });
  if (!npmIsRecent(npmVersion)) {
    fail(`npm ${npmVersion.trim()} cannot move a dist-tag with OIDC; need ${MIN_NPM.join(".")}+`);
  }
  const wasOnNpm = onNpm(version, npm(["view", `${name}@${version}`, "version", "--json"]));
  if (wasOnNpm === null) fail(`npm could not tell whether ${name}@${version} is published`);
  const published = spawnSync("pnpm", PUBLISH, { stdio: "inherit" });
  if (published.status !== 0) process.exit(published.status ?? 1);
  const latest = npm(["view", name, "dist-tags.latest"]);
  const move = latestMove({
    name,
    version,
    wasOnNpm: wasOnNpm === true,
    latest: latest.status === 0 ? latest.stdout.trim() : null,
  });
  if (move === null) {
    console.info(
      `release: latest left as it is (${name}@${version} was published before, or is latest)`,
    );
    return;
  }
  const moved = spawnSync("npm", move, { stdio: "inherit" });
  if (moved.status !== 0) {
    fail(
      `${name}@${version} is published, but latest was not moved: run \`npm ${move.join(" ")}\` (RELEASING.md)`,
    );
  }
};

if (import.meta.main) release();
