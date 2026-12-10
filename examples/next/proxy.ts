import { createNextProxy } from "@graytower/node/next";
import { type NextRequest, NextResponse } from "next/server";

// Serves the tracker from this site at /_e, so fewer ad blockers stop it. The secret comes from
// GRAYTOWER_PROXY_SECRET; on Vercel, the visitor's IP and location come from the platform.
const graytower = createNextProxy({
  prefix: "/_e",
  // Only for this example's CI. Leave it out in your app.
  baseUrl: process.env.GRAYTOWER_BASE_URL,
});

export async function proxy(request: NextRequest) {
  return (await graytower(request)) ?? NextResponse.next();
}

export const config = { matcher: ["/_e/:path*"] };
