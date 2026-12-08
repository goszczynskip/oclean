// Usage:
//   node e2e/fixtures/build.ts <root>
//     a fixture home under <root>; then, confined to it:
//     OCLEAN_HOME=<root>/home node src/main.ts measure --config <root>/config.json
//
//   node e2e/fixtures/build.ts --from-real-db <root>
//     a copy of the real database under <root>/state, read-only; then:
//     OCLEAN_STATE=<root>/state OCLEAN_READ_ONLY=1 node src/main.ts measure --latest --config <root>/config.json
import { resolve } from "node:path";
import { copyRealDatabase } from "./realDb.ts";
import { buildWorld } from "./world.ts";

const args = process.argv.slice(2);
const fromRealDb = args.includes("--from-real-db");
const root = args.find((arg) => arg !== "--from-real-db");

if (root === undefined) {
  console.error("usage: node e2e/fixtures/build.ts [--from-real-db] <root>");
  process.exitCode = 2;
} else if (fromRealDb) {
  const place = await copyRealDatabase(resolve(root));
  if (place === null) {
    console.error("there is no real database to copy");
    process.exitCode = 1;
  } else console.log(JSON.stringify(place, null, 2));
} else {
  console.log(JSON.stringify(await buildWorld(resolve(root)), null, 2));
}
