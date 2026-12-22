/**
 * The browser talks only to this Next.js server on port 3000; /api/v1/* is
 * proxied to the Express backend on 127.0.0.1:4000. That keeps the SRS base URL
 * (http://localhost:3000/api/v1) and makes the session cookie first-party.
 */
const BACKEND = process.env.MARS_BACKEND_URL || 'http://127.0.0.1:4000';

module.exports = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Offline: never call home.
  images: { unoptimized: true },
  async rewrites() {
    return [{ source: '/api/v1/:path*', destination: `${BACKEND}/api/v1/:path*` }];
  },
};
