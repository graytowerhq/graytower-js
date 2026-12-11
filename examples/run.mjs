// Builds, starts, and checks each example, as installed from the packed SDK (examples/.pack).
//
//   node examples/run.mjs next express hono worker          against a local mock API
//   node examples/run.mjs --live next express hono worker   against a real Graytower deployment
//
// --live needs GRAYTOWER_CI_BASE_URL and GRAYTOWER_SERVER_EVENT_KEY (a gtt_ test key), like
// packages/node/smoke/integration.mjs. Install each example first (npm install in its folder).
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const here = import.meta.dirname;
const args = process.argv.slice(2);
const live = args.includes("--live");
const names = args.filter((arg) => !arg.startsWith("--"));
const PROXY_SECRET = `gtp_${"e".repeat(43)}`;
// A website write key's shape (43 characters), for the crawler hits the mock receives.
const WRITE_KEY = "Xq3v9LmZ2pRt8YwKc4NfB7hJd1SgA6eU0oTiPzVyQ5E";
const GPTBOT =
  "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.3; +https://openai.com/gptbot";
const CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
// Live runs use the CI website's fixed visitor, like the integration script.
const VISITOR = live
  ? "00000000-0000-4000-8000-00000000c1c1"
  : "3f2c8a1e-5b7d-4c9e-8f1a-2b3c4d5e6f70";

/** A stand-in for graytower.app: the event API and the tracker paths. Records what arrived. */
async function startMock() {
  const received = { events: [], collect: [], crawlerHits: [] };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      const json = (status, body) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.url === "/js/script.js") {
        res.writeHead(200, {
          "content-type": "text/javascript",
          "cache-control": "public, max-age=60",
        });
        return res.end(req.method === "HEAD" ? undefined : "/* tracker */");
      }
      if (req.url === "/api/collect") {
        received.collect.push({ headers: req.headers, body: raw });
        res.writeHead(204, { "cache-control": "public, max-age=60" });
        return res.end();
      }
      if (req.url === "/api/v1/crawler-hits" && req.method === "POST") {
        received.crawlerHits.push({ headers: req.headers, body: JSON.parse(raw) });
        return json(202, { data: { status: "accepted" }, requestId: "req_mock" });
      }
      if (req.url === "/api/v1/events/batch") {
        const { operations } = JSON.parse(raw);
        received.events.push(...operations);
        return json(202, {
          data: { results: operations.map((op) => ({ eventId: op.eventId, status: "accepted" })) },
        });
      }
      if (req.url === "/api/v1/events") {
        const event = JSON.parse(raw);
        received.events.push(event);
        return json(202, { data: { eventId: event.eventId, status: "accepted" } });
      }
      json(404, { error: { code: "not_found", message: req.url, requestId: "req_mock" } });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    received,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Runs a command to completion; rejects with its output when it fails. */
function run(script, scriptArgs, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...scriptArgs], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.on("exit", (code) =>
      code === 0 ? resolve(output) : reject(new Error(`${script} exited ${code}\n${output}`)),
    );
  });
}

/** Starts a long-running server. Returns a stop function that ends its whole process tree. */
function startServer(script, scriptArgs, { cwd, env }) {
  const child = spawn(process.execPath, [script, ...scriptArgs], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  return {
    output: () => output,
    stop() {
      if (child.exitCode !== null) return;
      if (process.platform === "win32") {
        spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
      } else {
        process.kill(-child.pid, "SIGTERM");
      }
    },
  };
}

async function waitForHttp(url, server, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await fetch(url);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error(`${url} didn't start:\n${server.output()}`);
}

/** Each example: start it, and return a request function and a stop function. */
const examples = {
  async next(env) {
    const cwd = join(here, "next");
    const next = join(cwd, "node_modules/next/dist/bin/next");
    await run(next, ["build"], { cwd, env });
    const port = await freePort();
    const server = startServer(next, ["start", "-p", String(port)], { cwd, env });
    await waitForHttp(`http://localhost:${port}/`, server);
    return {
      // Off Vercel, Next.js has no visitor IP it can trust.
      proxy: { ip: undefined },
      // proxy.ts runs before the page, so there's no status to send.
      crawlers: { ip: undefined, status: undefined },
      request: (path, init) => fetch(`http://localhost:${port}${path}`, init),
      stop: server.stop,
      output: server.output,
    };
  },
  express: (env) => nodeServer("express", env),
  hono: (env) => nodeServer("hono", env),
  async worker(env) {
    const cwd = join(here, "worker");
    const wrangler = join(cwd, "node_modules/wrangler/bin/wrangler.js");
    // Bundles the worker as `wrangler deploy` would, with the "workerd" export conditions.
    await run(wrangler, ["deploy", "--dry-run", "--outdir", "dist"], { cwd, env });
    const require = createRequire(join(cwd, "package.json"));
    const { Miniflare, convertV4MiniflareOptions } = await import(
      pathToFileURL(require.resolve("miniflare")).href
    );
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        scriptPath: join(cwd, "dist/index.js"),
        compatibilityDate: "2026-07-01",
        bindings: env,
      }),
    );
    return {
      proxy: { ip: ["203.0.113.7"], country: "DE" },
      // withCrawlerTracking() sends the response's status; Cloudflare's header gives the IP.
      crawlers: { ip: "203.0.113.7", status: 404 },
      // Cloudflare sets CF-Connecting-IP and request.cf on every request; Miniflare doesn't.
      request: (path, init = {}) =>
        mf.dispatchFetch(`http://example.test${path}`, {
          ...init,
          headers: { ...init.headers, "cf-connecting-ip": "203.0.113.7" },
          cf: { country: "DE", regionCode: "HE", city: "Frankfurt am Main" },
        }),
      stop: () => mf.dispose(),
      output: () => "",
    };
  },
};

async function nodeServer(name, env) {
  const cwd = join(here, name);
  const port = await freePort();
  const server = startServer(join(cwd, "server.js"), [], { cwd, env: { ...env, PORT: port } });
  await waitForHttp(`http://localhost:${port}/`, server);
  return {
    // The socket address: the check connects from this machine.
    proxy: { ip: ["127.0.0.1", "::1", "::ffff:127.0.0.1"] },
    request: (path, init) => fetch(`http://localhost:${port}${path}`, init),
    stop: server.stop,
    output: server.output,
  };
}

async function waitFor(find, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = find();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return undefined;
}

async function checkExample(app, mock, expect) {
  const response = await app.request("/api/upgrade", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: `theme=dark; _gt_id=${VISITOR}` },
    body: JSON.stringify({ plan: "pro" }),
  });
  const body = await response.json().catch(() => ({}));
  expect("send() answers accepted", response.status === 200 && body.status === "accepted", body);
  expect("the visitor ID comes from the cookie", body.visitorId === VISITOR, body);

  if (mock) {
    for (const type of ["plan_upgraded", "plan_viewed"]) {
      const event = await waitFor(() => mock.received.events.find((e) => e.type === type));
      expect(
        `${type} arrived for the visitor`,
        event?.anonymousId === VISITOR && event?.params?.plan === "pro",
        event,
      );
    }
  }

  if (mock && app.crawlers) await checkCrawlers(app, mock, expect);

  if (!app.proxy) return;
  const script = await app.request("/_e/js/script.js");
  const text = await script.text();
  expect(
    "the proxy serves the tracker",
    script.status === 200 && (mock ? text === "/* tracker */" : text.length > 0),
    script.status,
  );
  const other = await app.request("/_e/not-the-tracker");
  expect("the proxy leaves other paths alone", other.status === 404, other.status);
  if (!mock) return;

  const collect = await app.request("/_e/api/collect", {
    method: "POST",
    headers: {
      "content-type": "text/plain",
      cookie: `session=secret; _gt_id=${VISITOR}`,
      "x-graytower-client-ip": "198.51.100.66",
    },
    body: '{"writeKey":"k"}',
  });
  expect(
    "the proxy forwards collect, uncached",
    collect.status === 204 && collect.headers.get("cache-control") === "no-store",
    collect.status,
  );
  const sent = mock.received.collect.at(-1);
  expect("cookies stay on the site", sent && sent.headers.cookie === undefined, sent?.headers);
  if (app.proxy.ip) {
    expect(
      "the secret and the trusted visitor IP are forwarded, not the browser's",
      sent?.headers["x-graytower-proxy-secret"] === PROXY_SECRET &&
        app.proxy.ip.includes(sent?.headers["x-graytower-client-ip"]) &&
        (app.proxy.country === undefined ||
          sent?.headers["x-graytower-client-country"] === app.proxy.country),
      sent?.headers,
    );
  } else {
    expect(
      "no visitor IP is invented, and the browser's is ignored",
      sent?.headers["x-graytower-client-ip"] === undefined,
      sent?.headers,
    );
  }
}

/** One hit for a crawler's request, none for a person's. Only against the mock: see the README. */
async function checkCrawlers(app, mock, expect) {
  const path = "/docs/start?ref=ai";
  const fromBot = (hit) => hit.body.userAgent === GPTBOT;
  await app.request(path, { headers: { "user-agent": GPTBOT, accept: "text/markdown" } });
  await waitFor(() => mock.received.crawlerHits.find(fromBot));
  // Hits go out after the response: give a second one time to arrive before counting.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const hits = mock.received.crawlerHits.filter(fromBot);
  const hit = hits[0];
  const { pathname, search } = hit ? new URL(hit.body.url) : {};
  expect(
    "a crawler's request is sent once, with its key and path, never its query",
    hits.length === 1 &&
      hit.body.key === WRITE_KEY &&
      hit.body.method === "GET" &&
      pathname === "/docs/start" &&
      search === "" &&
      hit.body.accept === "markdown" &&
      hit.headers["user-agent"]?.startsWith("@graytower/crawlers/"),
    hits.map((h) => h.body),
  );
  expect(
    "the hit has the trusted IP and the status, when the platform gives them",
    hit?.body.ip === app.crawlers.ip && hit?.body.status === app.crawlers.status,
    hit?.body,
  );

  await app.request(path, { headers: { "user-agent": CHROME } });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(
    "a person's request is never sent",
    !mock.received.crawlerHits.some((h) => h.body.userAgent === CHROME),
    mock.received.crawlerHits.map((h) => h.body.userAgent),
  );
}

const unknown = names.filter((name) => !examples[name]);
if (names.length === 0 || unknown.length > 0) {
  console.error(`Usage: node examples/run.mjs [--live] ${Object.keys(examples).join(" ")}`);
  process.exit(1);
}
if (live) {
  const key = process.env.GRAYTOWER_SERVER_EVENT_KEY ?? "";
  if (!process.env.GRAYTOWER_CI_BASE_URL || !key.startsWith("gtt_")) {
    console.error("--live needs GRAYTOWER_CI_BASE_URL and a gtt_ GRAYTOWER_SERVER_EVENT_KEY.");
    process.exit(1);
  }
}

let failed = false;
for (const name of names) {
  const mock = live ? undefined : await startMock();
  const env = {
    GRAYTOWER_BASE_URL: live ? process.env.GRAYTOWER_CI_BASE_URL : mock.url,
    GRAYTOWER_SERVER_EVENT_KEY: live ? process.env.GRAYTOWER_SERVER_EVENT_KEY : "gts_example_mock",
    GRAYTOWER_PROXY_SECRET: PROXY_SECRET,
    // Only against the mock: the live API would refuse localhost, which isn't the CI website's
    // domain. The integration job sends a live crawler hit from packages/crawlers instead.
    ...(live ? {} : { GRAYTOWER_WRITE_KEY: WRITE_KEY }),
    NEXT_TELEMETRY_DISABLED: "1",
  };
  let app;
  try {
    app = await examples[name](env);
    const failures = [];
    await checkExample(app, mock, (label, ok, detail) => {
      console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${label}`);
      if (!ok) failures.push(`${label}: ${JSON.stringify(detail)}`);
    });
    if (failures.length > 0) {
      failed = true;
      console.error(failures.join("\n"));
      console.error(app.output());
    }
  } catch (error) {
    failed = true;
    console.error(`FAIL ${name}: ${error.stack ?? error}`);
  } finally {
    await app?.stop();
    await mock?.close();
  }
}
// Not process.exit(): it can abort while Miniflare is still closing its handles (seen on Windows).
process.exitCode = failed ? 1 : 0;
