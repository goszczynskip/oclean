import { Command } from "effect/cli";
import { projectDetail } from "../workflows/project.ts";
import { renderProject } from "./render.ts";
import { projectJson } from "./json.ts";
import { live } from "./layers.ts";
import { pathArgument, runAndPrint } from "./shared.ts";

export const projectCommand = Command.make("project", { path: pathArgument }, ({ path }) =>
  runAndPrint(
    projectDetail(path),
    { text: renderProject, json: projectJson },
    live({ sync: false }),
  ),
).pipe(
  Command.withDescription(
    "Show one project (a repository and its worktrees): its size, what a run would propose, what is kept",
  ),
);
