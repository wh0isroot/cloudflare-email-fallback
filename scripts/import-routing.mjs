import { readFileSync } from "node:fs";
import { routesFromRules } from "../src/worker.mjs";

try {
  const results = process.argv.slice(2).map(file => JSON.parse(readFileSync(file, "utf8")));
  if (!results.length || results.some(page => !page.success || !Array.isArray(page.result))) {
    throw new Error("Supply successful Cloudflare rules API JSON page files");
  }
  const routes = routesFromRules(results.flatMap(page => page.result));
  if (!Object.keys(routes).length) throw new Error("No enabled exact-match forwarding rules found");
  process.stdout.write(JSON.stringify(routes) + "\n");
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
