import { trackCrawler } from "@graytower/crawlers";
import { createNextProxy } from "@graytower/node/next";
import { type NextFetchEvent, type NextRequest, NextResponse } from "next/server";

// Serves the tracker from this site at /_e, so fewer ad blockers stop it. The secret comes from
// GRAYTOWER_PROXY_SECRET; on Vercel, the visitor's IP and location come from the platform.
const graytower = createNextProxy({
  prefix: "/_e",
  // Only for this example's CI. Leave it out in your app.
  baseUrl: process.env.GRAYTOWER_BASE_URL,
});

export async function proxy(request: NextRequest, event: NextFetchEvent) {
  // Sends requests from AI crawlers, search bots and AI agents to AI visibility. It returns at
  // once and never throws; people's requests are never sent. `ctx: event` keeps the function
  // alive until the hit is out. The key is the website's public write key.
  trackCrawler(request, {
    key: process.env.GRAYTOWER_WRITE_KEY ?? "",
    ctx: event,
    baseUrl: process.env.GRAYTOWER_BASE_URL, // CI only, as above
  });
  return (await graytower(request)) ?? NextResponse.next();
}

// Every page, for crawler tracking (the proxy only answers under /_e). Next.js's own build files
// are left out: crawlers rarely fetch them, and the package would skip them anyway.
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
