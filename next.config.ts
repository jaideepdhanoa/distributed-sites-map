import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ["nodemailer"],
  outputFileTracingIncludes: {
    // Brackets are literal segment names, so the glob escapes them.
    "/api/[[]...route[]]": [
      "./db/migrations/**/*.sql",
      "./config/timeline.json",
      "./config/timeline-terms.json",
      "./config/alerts.json",
    ],
  },
  outputFileTracingExcludes: {
    "/**": ["./data/**"],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
