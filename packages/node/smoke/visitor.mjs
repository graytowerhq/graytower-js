// Checks @graytower/node/visitor in each runtime: reads _gt_id from a Web Request and a raw
// Cookie header, and returns undefined when it's missing. Throws on a wrong answer.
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
