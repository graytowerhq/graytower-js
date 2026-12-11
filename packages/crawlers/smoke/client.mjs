// Runs the scenario in Node, Bun, or Deno against the built package:
//   <runtime> smoke/client.mjs <baseUrl>
import * as crawlers from "../dist/index.js";
import * as node from "../dist/node.js";
import { runScenario } from "./scenario.mjs";

const args = globalThis.Deno ? globalThis.Deno.args : process.argv.slice(2);
await runScenario(crawlers, node, args[0]);
