// Runs the built package in real runtimes against a local mock API.
//
//   node smoke/run.mjs node bun deno workerd edge-light
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "../dist");
const scenario = readFileSync(join(here, "scenario.mjs"), "utf8");

/** A stand-in for POST /api/v1/crawler-hits that records what arrived. */
async function startMockApi() {
  const hits = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      hits.push({ path: req.url, headers: req.headers, body: JSON.parse(raw || "{}") });
      res.writeHead(202, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: { status: "accepted" } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    hits,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const runtimes = {
  node: (api) => run(process.execPath, [join(here, "client.mjs"), api.url]),
  bun: (api) => run("bun", [join(here, "client.mjs"), api.url]),
  deno: (api) =>
    run("deno", [
      "run",
      "--allow-net=127.0.0.1",
      "--allow-read",
      join(here, "client.mjs"),
      api.url,
    ]),
  async workerd(api) {
    const { Miniflare } = await import("miniflare");
    const mf = new Miniflare({
      compatibilityDate: "2026-07-01",
      modules: [
        {
          type: "ESModule",
          path: "worker.mjs",
          contents: `
            import * as crawlers from "./index.js";
            import { runScenario } from "./scenario.mjs";
            const tracked = crawlers.withCrawlerTracking(
              () => new Response("gone", { status: 410 }),
              (env) => ({ key: env.KEY, baseUrl: env.BASE_URL }),
            );
            export default {
              async fetch(request, env, ctx) {
                if (new URL(request.url).pathname === "/scenario") {
                  try {
                    await runScenario(crawlers, null, env.BASE_URL);
                    return new Response("ok");
                  } catch (error) {
                    return new Response(String(error?.stack ?? error), { status: 500 });
                  }
                }
                return tracked(request, env, ctx);
              },
            };`,
        },
        {
          type: "ESModule",
          path: "index.js",
          contents: readFileSync(join(dist, "index.js"), "utf8"),
        },
        { type: "ESModule", path: "scenario.mjs", contents: scenario },
      ],
      bindings: { BASE_URL: api.url, KEY: "Xq3v9LmZ2pRt8YwKc4NfB7hJd1SgA6eU0oTiPzVyQ5E" },
    });
    try {
      const result = await mf.dispatchFetch("http://worker/scenario");
      if (!result.ok) throw new Error(await result.text());
      // The wrapped handler returns before the hit is sent: ctx.waitUntil carries it.
      const gone = await mf.dispatchFetch("https://example.com/page", {
        headers: { "user-agent": "ClaudeBot/1.0" },
      });
      if (gone.status !== 410) throw new Error(`The handler's response changed: ${gone.status}`);
      await waitFor(api, 3);
    } finally {
      await mf.dispose();
    }
  },
  async "edge-light"(api) {
    const { EdgeRuntime } = await import("edge-runtime");
    const runtime = new EdgeRuntime({
      initialCode: `
        const module = { exports: {} };
        (function (module, exports) {
          ${readFileSync(join(dist, "index.cjs"), "utf8")}
        })(module, module.exports);
        ${scenario.replace("export async function", "async function")}
        globalThis.__run = (url) => runScenario(module.exports, null, url);
      `,
    });
    await runtime.evaluate(`__run(${JSON.stringify(api.url)})`);
  },
};

async function waitFor(api, count, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (api.hits.length < count && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const wanted = process.argv.slice(2);
if (wanted.length === 0) wanted.push("node");
let failed = false;
for (const name of wanted) {
  const runtime = runtimes[name];
  if (!runtime)
    throw new Error(`Unknown runtime ${name}. Use: ${Object.keys(runtimes).join(", ")}`);
  const api = await startMockApi();
  try {
    await runtime(api);
    const expected = name === "workerd" ? 3 : 2;
    await waitFor(api, expected);
    if (api.hits.length !== expected) {
      throw new Error(
        `Expected ${expected} hits, got ${api.hits.length}: ${JSON.stringify(api.hits)}`,
      );
    }
    for (const hit of api.hits) {
      if (hit.path !== "/api/v1/crawler-hits") throw new Error(`Sent to ${hit.path}`);
      if (!/^@graytower\/crawlers\/\S+$/.test(hit.headers["user-agent"] ?? "")) {
        throw new Error(`Unexpected User-Agent: ${hit.headers["user-agent"]}`);
      }
      if (hit.headers.origin !== undefined) throw new Error("An Origin header was sent");
    }
    const llms = api.hits.find((hit) => hit.body.url === "https://example.com/llms.txt");
    if (llms?.body.ip !== "20.171.207.130" || llms.body.status !== 200) {
      throw new Error(`Unexpected hit: ${JSON.stringify(llms?.body)}`);
    }
    if (!api.hits.some((hit) => hit.body.method === "HEAD" && hit.body.status === 304)) {
      throw new Error("The HEAD /sitemap.xml hit is missing");
    }
    if (name === "workerd" && !api.hits.some((hit) => hit.body.status === 410)) {
      throw new Error("withCrawlerTracking didn't send the handler's status");
    }
    console.log(`ok   ${name}: ${api.hits.length} hits, ${api.hits[0].headers["user-agent"]}`);
  } catch (error) {
    failed = true;
    console.error(`FAIL ${name}: ${error.stack ?? error}`);
  } finally {
    await api.close();
  }
}
process.exit(failed ? 1 : 0);
