// Runs the scenario in Node, Bun, or Deno against the built package:
//   <runtime> smoke/client.mjs <baseUrl>
import * as sdk from "../dist/index.js";
import * as visitor from "../dist/visitor.js";
import { runScenario } from "./scenario.mjs";
import { checkVisitor } from "./visitor.mjs";

checkVisitor(visitor);
const args = globalThis.Deno ? globalThis.Deno.args : process.argv.slice(2);
const ids = await runScenario(sdk, args[0]);
console.log(JSON.stringify({ ids }));
