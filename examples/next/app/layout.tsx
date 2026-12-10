import Script from "next/script";
import type { ReactNode } from "react";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        {/* The tracker, served from this site through proxy.ts (/_e is the proxy's prefix). */}
        <Script
          src="/_e/js/script.js"
          strategy="afterInteractive"
          data-domain="example.com"
          data-write-key={process.env.NEXT_PUBLIC_GRAYTOWER_WRITE_KEY}
        />
      </body>
    </html>
  );
}
