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
