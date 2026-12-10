import { Graytower } from "@graytower/node";
import { createGraytowerNext } from "@graytower/node/next";

/**
 * The Graytower helpers for this app, bound to one client per process. The key comes from
 * GRAYTOWER_SERVER_EVENT_KEY. Without options of your own, import the helpers straight from
 * "@graytower/node/next" instead: `import { track } from "@graytower/node/next"`.
 */
export const graytower = createGraytowerNext(
  () =>
    new Graytower({
      // Only for this example's CI, which points it at a test server. Leave it out in your app.
      baseUrl: process.env.GRAYTOWER_BASE_URL,
    }),
);
