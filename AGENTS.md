# Rules no check can enforce

- Never run a changing `cleanup` command against the real home or database. Use a fixture home (`pnpm e2e`,
  `OCLEAN_HOME=…`) or `OCLEAN_READ_ONLY=1`.
- In a real run, never decide, approve, confirm a Destructive step, discard a worktree's changes or choose an owner
  for a contested path on the owner's behalf: ask, then pass exactly what they said.
- `pnpm check` must pass (the tests are Vitest; `pnpm e2e` is separate). Never weaken a lint, cap or test to get
  there: restructure.
- When behaviour changes, change the tests that state it in the same commit.
- A GUI change: run `pnpm e2e`, open the screenshots in `e2e/artifacts/<scenario>/`, and name the ones you looked
  at.
- Deep modules with narrow interfaces, no pass-through wrappers; readable over dense; tests assert behaviour, never
  the implementation.
