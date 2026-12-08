// After changing a schema: `pnpm db:generate --name <change>` writes the next migration in drizzle/;
// a database of a history drizzle/ does not have is never upgraded (src/store/history.ts).
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: ["./src/store/schema.ts", "./src/store/schemaSurvey.ts"],
  out: "./drizzle",
});
