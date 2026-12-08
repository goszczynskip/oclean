// A command line as diagnostics record it: its subcommand, and its arguments without file
// contents (a config written with `config --set` is recorded by its size only).

export const recordedArgs = (args: ReadonlyArray<string>) =>
  args.map((arg, at) => (args[at - 1] === "--set" ? `<${arg.length} characters>` : arg));

// The subcommand: the first word that is not a flag ("measure"); none for `cleanup --help`.
export const commandOf = (args: ReadonlyArray<string>) =>
  args.find((arg) => !arg.startsWith("-")) ?? "";
