// Runs the built package in real runtimes against a local mock API.
//
//   node smoke/run.mjs node bun deno workerd edge-light
//
// Each runtime runs smoke/scenario.mjs. Workers also run many concurrent requests that each
// create their own client and return before delivery, relying on ctx.waitUntil().
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { proxyCollectInit } from "./helpers.mjs";
import { startMockApi } from "./server.mjs";

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "../dist");
const ANON = "123e4567-e89b-42d3-a456-426614174000";

const runtimes = {
  async node(api) {
    return idsFrom(await run(process.execPath, [join(here, "client.mjs"), api.url]));
  },
  async bun(api) {
    return idsFrom(await run("bun", [join(here, "client.mjs"), api.url]));
  },
  async deno(api) {
    return idsFrom(
      await run("deno", [
        "run",
        "--allow-net=127.0.0.1",
        "--allow-read",
        join(here, "client.mjs"),
        api.url,
      ]),
    );
  },
  async workerd(api) {
    const { Miniflare } = await import("miniflare");
    const mf = new Miniflare({
      compatibilityDate: "2026-07-01",
      modules: [
        {
          type: "ESModule",
          path: "worker.mjs",
          contents: `
            import * as sdk from "./edge.js";
            import * as visitor from "./visitor.js";
            import * as stripe from "./stripe.js";
            import * as proxyModule from "./proxy.js";
            import { runScenario } from "./scenario.mjs";
            import { checkProxy, checkStripe, checkVisitor } from "./helpers.mjs";
            export default {
              async fetch(request, env, ctx) {
                if (new URL(request.url).pathname.startsWith("/_e/")) {
                  try {
                    // No info: the proxy must find the IP and geo on Workers by itself.
                    return Response.json({ headers: await checkProxy(proxyModule, request) });
                  } catch (error) {
                    return Response.json({ error: String(error && error.stack || error) });
                  }
                }
                if (new URL(request.url).pathname === "/scenario") {
                  try {
                    checkVisitor(visitor);
                    checkStripe(stripe);
                    return Response.json({ ids: await runScenario(sdk, env.BASE_URL) });
                  } catch (error) {
                    return Response.json({ error: String(error && error.stack || error) });
                  }
                }
                // One client per request, as the docs say for Workers. It returns before delivery.
                const graytower = new sdk.Graytower({ apiKey: "gts_smoke_events", baseUrl: env.BASE_URL, ctx, random: () => 0 });
                const ids = [];
                for (let i = 0; i < 3; i++) {
                  const eventId = sdk.createEventId();
                  ids.push(eventId);
                  graytower.track("smoke_worker", { anonymousId: "${ANON}", eventId });
                }
                return Response.json({ ids });
              },
            };`,
        },
        {
          type: "ESModule",
          path: "edge.js",
          contents: readFileSync(join(dist, "edge.js"), "utf8"),
        },
        {
          type: "ESModule",
          path: "scenario.mjs",
          contents: readFileSync(join(here, "scenario.mjs"), "utf8"),
        },
        {
          type: "ESModule",
          path: "visitor.js",
          contents: readFileSync(join(dist, "visitor.js"), "utf8"),
        },
        {
          type: "ESModule",
          path: "stripe.js",
          contents: readFileSync(join(dist, "stripe.js"), "utf8"),
        },
        {
          type: "ESModule",
          path: "proxy.js",
          contents: readFileSync(join(dist, "proxy.js"), "utf8"),
        },
        {
          type: "ESModule",
          path: "helpers.mjs",
          contents: readFileSync(join(here, "helpers.mjs"), "utf8"),
        },
      ],
      bindings: { BASE_URL: api.url },
    });
    try {
      const scenario = await (await mf.dispatchFetch("http://worker/scenario")).json();
      if (!scenario.ids) throw new Error(`Scenario failed in workerd: ${JSON.stringify(scenario)}`);
      const proxied = await (
        await mf.dispatchFetch("http://worker/_e/api/collect", {
          ...proxyCollectInit(),
          headers: { ...proxyCollectInit().headers, "cf-connecting-ip": "203.0.113.7" },
          // Miniflare passes cf to workerd in a header, which mangles non-ASCII text, so the city
          // here is ASCII; encoding "São Paulo" is covered by the unit tests.
          cf: { country: "BR", regionCode: "SP", city: "Rio Claro" },
        })
      ).json();
      expectProxied(proxied, "workerd", {
        "x-graytower-client-ip": "203.0.113.7",
        "x-graytower-client-country": "BR",
        "x-graytower-client-region": "SP",
        "x-graytower-client-city": "Rio%20Claro",
      });
      const responses = await Promise.all(
        Array.from({ length: 20 }, (_, i) => mf.dispatchFetch(`http://worker/track?n=${i}`)),
      );
      const tracked = (await Promise.all(responses.map((r) => r.json()))).flatMap((b) => b.ids);
      await waitFor(api, tracked);
      return [...scenario.ids, ...tracked];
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
          ${readFileSync(join(dist, "edge.cjs"), "utf8")}
        })(module, module.exports);
        globalThis.__sdk = module.exports;
        const visitorModule = { exports: {} };
        (function (module, exports) {
          ${readFileSync(join(dist, "visitor.cjs"), "utf8")}
        })(visitorModule, visitorModule.exports);
        const stripeModule = { exports: {} };
        (function (module, exports) {
          ${readFileSync(join(dist, "stripe.cjs"), "utf8")}
        })(stripeModule, stripeModule.exports);
        const proxyModule = { exports: {} };
        (function (module, exports) {
          ${readFileSync(join(dist, "proxy.cjs"), "utf8")}
        })(proxyModule, proxyModule.exports);
        ${readFileSync(join(here, "scenario.mjs"), "utf8").replace("export async function", "async function")}
        ${readFileSync(join(here, "helpers.mjs"), "utf8").replace(/export (async )?function/g, "$1function")}
        globalThis.__proxy = () =>
          checkProxy(
            proxyModule.exports,
            new Request("https://site.test/_e/api/collect", proxyCollectInit()),
            { clientIp: "2001:db8::7", geo: { country: "DE", city: "Frankfurt am Main" } },
          );
        globalThis.__run = (url) => {
          checkVisitor(visitorModule.exports);
          checkStripe(stripeModule.exports);
          return runScenario(globalThis.__sdk, url);
        };
      `,
    });
    expectProxied({ headers: await runtime.evaluate("__proxy()") }, "edge-light", {
      "x-graytower-client-ip": "2001:db8::7",
      "x-graytower-client-country": "DE",
      "x-graytower-client-city": "Frankfurt%20am%20Main",
    });
    return runtime.evaluate(`__run(${JSON.stringify(api.url)})`);
  },
};

/** The proxy forwarded the trusted headers it should, and never the ones the browser sent. */
function expectProxied(result, runtime, expected) {
  if (!result.headers) throw new Error(`Proxy check failed in ${runtime}: ${result.error}`);
  const want = { "x-graytower-proxy-secret": `gtp_${"s".repeat(43)}`, ...expected };
  for (const [name, value] of Object.entries(want)) {
    if (result.headers[name] !== value) {
      throw new Error(
        `Proxy in ${runtime}: ${name} was ${result.headers[name]}, expected ${value}`,
      );
    }
  }
}

function idsFrom({ stdout }) {
  return JSON.parse(stdout.trim().split("\n").pop()).ids;
}

async function waitFor(api, ids, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const received = new Set(api.received.events.map((e) => e.eventId));
    if (ids.every((id) => received.has(id))) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Not every event reached the API");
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
    const ids = await runtime(api);
    await waitFor(api, ids);
    const counts = new Map();
    for (const event of api.received.events)
      counts.set(event.eventId, (counts.get(event.eventId) ?? 0) + 1);
    if ([...counts.values()].some((n) => n > 1)) throw new Error("An event was stored twice");
    if (api.received.attributions.length < 1) throw new Error("No payment attribution arrived");
    const agents = [...api.received.userAgents].join(", ");
    if (
      ![...api.received.userAgents].every((ua) =>
        /^graytower-node\/\S+ \(\S+\/\S+; api\/v1\)$/.test(ua),
      )
    ) {
      throw new Error(`Unexpected User-Agent: ${agents}`);
    }
    console.log(`ok   ${name}: ${ids.length} events delivered once each (${agents})`);
  } catch (error) {
    failed = true;
    console.error(`FAIL ${name}: ${error.stack ?? error}`);
  } finally {
    await api.close();
  }
}
process.exit(failed ? 1 : 0);
