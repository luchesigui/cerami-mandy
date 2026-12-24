// Report-only so that a missing origin shows up in the browser console instead of
// breaking the shop or the checkout.
function reportOnlyPolicy(isDev) {
  return [
    "default-src 'self'",
    // Next.js renders inline scripts; `next dev` also needs eval.
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https://cdn.sanity.io",
    "font-src 'self'",
    // SanityLive listens to the project's API host; `next dev` reloads over websockets.
    `connect-src 'self' https://*.api.sanity.io https://*.apicdn.sanity.io${isDev ? " ws: wss:" : ""}`,
    "form-action 'self'",
    "object-src 'none'",
    "base-uri 'self'",
  ].join("; ")
}

/**
 * @type {import('next').NextConfig}
 */
const nextConfig = {
  reactStrictMode: true,
  allowedDevOrigins: ["mac-mini", "mac-mini.local", "192.168.1.235"],
  logging: {
    fetches: {
      fullUrl: true,
    },
  },
  images: {
    // The widest gallery slide is 800px. Bag thumbnails are 80px.
    deviceSizes: [320, 384, 480, 640, 768, 960, 1080, 1200, 1440, 1600],
    imageSizes: [80, 160, 240],
  },
  async headers() {
    const isDev = process.env.NODE_ENV === "development"
    return [
      ...["/api/:path*", "/conta", "/entrar"].map((source) => ({
        source,
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      })),
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          // Enforced on its own: browsers ignore frame-ancestors in a report-only policy.
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          {
            key: "Content-Security-Policy-Report-Only",
            value: reportOnlyPolicy(isDev),
          },
        ],
      },
    ]
  },
  // URLs from the Medusa starter carried a country prefix (/br/sacola) and had a /cart page.
  async redirects() {
    return [
      { source: "/:cc(br|dk|us)", destination: "/", permanent: true },
      { source: "/:cc(br|dk|us)/:path*", destination: "/:path*", permanent: true },
      { source: "/cart", destination: "/sacola", permanent: true },
      { source: "/privacidade", destination: "/politica-de-privacidade", permanent: true },
      { source: "/termos", destination: "/termos-de-uso", permanent: true },
      { source: "/trocas", destination: "/trocas-e-devolucoes", permanent: true },
    ]
  },
}

module.exports = nextConfig
