# Contributing

oclean is an alpha with one maintainer, and it changes fast: open an issue before a large change, so it does not
collide with work in flight.

## Set up

macOS, Node 24 or later (`.nvmrc`), pnpm 12 (`corepack enable`; `packageManager` pins the version), `zstd`.

```sh
pnpm install
pnpm check   # lint, format check, typecheck, tests, plugin build: must pass
pnpm format  # oxfmt
```

`pnpm e2e` runs the Disk panel in the real OpenCode Desktop (`/Applications/OpenCode.app`) on a fixture home, with
the app isolated under a temporary folder; run it for any change to the panel or the plugin's loading, and look at
the screenshots in `e2e/artifacts/<scenario>/`. It needs a Mac with a screen, so CI does not run it.

## Rules

[AGENTS.md](AGENTS.md) holds the rules no check enforces; they apply to people as much as to agents. In short:

- Never run a changing command against your real home or database while developing: use `OCLEAN_HOME=<folder>`
  (a fixture home) or `OCLEAN_READ_ONLY=1`.
- When behaviour changes, change the tests that state it in the same commit. Never weaken a lint, cap or test to get
  `pnpm check` to pass.
- `README.md`'s generated sections come from the code: `pnpm docs:gen`.

## Releases

A change someone using oclean would notice comes with a changeset (`pnpm changeset`); see
[RELEASING.md](RELEASING.md).

By contributing you agree that your contribution is licensed under GPL-3.0-only, like the rest of the project.
