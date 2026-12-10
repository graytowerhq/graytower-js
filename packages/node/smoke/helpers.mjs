// Checks the helper entries in each runtime. Throws on a wrong answer.

// @graytower/node/visitor: reads _gt_id from a Web Request and a raw Cookie header, and returns
// undefined when it's missing.
export function checkVisitor({ getVisitorId }) {
  const id = "3f2c8a1e-5b7d-4c9e-8f1a-2b3c4d5e6f70";
  const request = new Request("https://example.com/", {
    headers: { cookie: `theme=dark; _gt_id=${id}` },
  });
  const results = [
    getVisitorId(request) === id,
    getVisitorId(`_gt_id=${id}`) === id,
    getVisitorId(new Request("https://example.com/")) === undefined,
  ];
  if (results.includes(false)) throw new Error(`getVisitorId failed: ${JSON.stringify(results)}`);
}

// @graytower/node/stripe: builds the metadata and leaves out an invalid visitor ID.
export function checkStripe({ checkoutMetadata }) {
  const id = "3f2c8a1e-5b7d-4c9e-8f1a-2b3c4d5e6f70";
  const both = checkoutMetadata({ visitorId: id, userId: "user_42" });
  const userOnly = checkoutMetadata({ visitorId: "nope", userId: "user_42" });
  const results = [
    both.graytower_visitor_id === id && both.graytower_user_id === "user_42",
    !("graytower_visitor_id" in userOnly) && userOnly.graytower_user_id === "user_42",
  ];
  if (results.includes(false))
    throw new Error(`checkoutMetadata failed: ${JSON.stringify(results)}`);
}

/**
 * Runs @graytower/node/proxy against a recording upstream: a script and a collector request.
 * Returns the headers the collector request was forwarded with.
 */
export async function checkProxy({ createProxy }, request, info) {
  const forwarded = [];
  const proxy = createProxy({
    secret: `gtp_${"s".repeat(43)}`,
    logger: { debug() {}, warn() {}, error() {} },
    fetch: async (url, init) => {
      forwarded.push({
        url,
        headers: Object.fromEntries(new Headers(init.headers).entries()),
        body: init.body ? new TextDecoder().decode(init.body) : undefined,
      });
      const script = url.endsWith(".js");
      return new Response(script ? "/* tracker */" : null, {
        status: script ? 200 : 204,
        headers: { "cache-control": "public, max-age=60", "set-cookie": "a=b" },
      });
    },
  });
  const script = await proxy(new Request("https://site.test/_e/js/script.js"));
  if (script.status !== 200 || (await script.text()) !== "/* tracker */") {
    throw new Error(`proxy: script answered ${script.status}`);
  }
  if (script.headers.get("set-cookie") !== null) throw new Error("proxy: set-cookie leaked");
  const collect = await proxy(request, info);
  if (collect.status !== 204 || collect.headers.get("cache-control") !== "no-store") {
    throw new Error(
      `proxy: collect answered ${collect.status} ${collect.headers.get("cache-control")}`,
    );
  }
  const sent = forwarded[1];
  if (sent?.url !== "https://graytower.app/api/collect" || sent.body !== '{"writeKey":"k"}') {
    throw new Error(`proxy: forwarded ${JSON.stringify(sent)}`);
  }
  if (sent.headers.cookie !== undefined) throw new Error("proxy: cookie forwarded");
  return sent.headers;
}

/** The collector request the proxy smoke check sends through a runtime. */
export function proxyCollectInit() {
  return {
    method: "POST",
    headers: {
      "content-type": "text/plain",
      cookie: "session=secret",
      "x-graytower-client-ip": "198.51.100.66",
    },
    body: '{"writeKey":"k"}',
  };
}
